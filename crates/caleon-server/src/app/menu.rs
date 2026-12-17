use super::*;
impl App {
    // ---- crawler

    /// Walks the device menu read-only. It only enters "goto:" entries of string lists and dynamic
    /// lists that open sub-menus, never presses yes/no, +/- or selections, and skips entries
    /// such as factory reset or firmware update. Blocking.
    pub fn crawl_menu(&self) -> Result<Value> {
        if self.crawling.swap(true, Ordering::SeqCst) {
            bail!("ya hay un recorrido del menú en curso");
        }
        let result = (|| {
            let ext = self.extended();
            self.crawl_done.store(0, Ordering::SeqCst);
            let expected = self
                .list_backups()
                .ok()
                .and_then(|l| l.first().and_then(|b| b["name"].as_str().map(String::from)))
                .and_then(|n| self.read_backup(&n).ok())
                .map(|b| count_nodes(&b["menu"]))
                .unwrap_or(0);
            self.crawl_expected.store(expected, Ordering::SeqCst);
            let root = self.retry(|| self.device.menu_action(ext, "", ""))?;
            let mut count = 0;
            let tree = self.crawl_node(ext, &root, vec![], 0, &mut count);
            let _ = self
                .device
                .menu_action(ext, root["id"].as_str().unwrap_or(""), "exit");
            tree
        })();
        self.crawling.store(false, Ordering::SeqCst);
        let tree = result?;
        let zones = zone_map(&tree);
        let sensors = sensor_map(&tree);
        let mut snap = self.snapshot.write().unwrap();
        if !zones.is_empty() {
            snap.zones = zones;
        }
        if !sensors.is_empty() {
            snap.sensors = sensors;
        }
        drop(snap);
        Ok(tree)
    }

    /// Retries a device call a few times, because the device occasionally drops a UDP answer.
    fn retry<T>(&self, mut f: impl FnMut() -> Result<T>) -> Result<T> {
        let mut last = None;
        for attempt in 0..4 {
            match f() {
                Ok(v) => return Ok(v),
                Err(e) => {
                    tracing::debug!("crawl retry {attempt}: {e}");
                    last = Some(e);
                    std::thread::sleep(std::time::Duration::from_millis(400 * (attempt + 1)));
                }
            }
        }
        Err(last.unwrap())
    }

    fn crawl_node(
        &self,
        ext: bool,
        menu: &Value,
        path: Vec<String>,
        depth: usize,
        count: &mut usize,
    ) -> Result<Value> {
        *count += 1;
        self.crawl_done.fetch_add(1, Ordering::SeqCst);
        let id = menu["id"].as_str().unwrap_or("").to_string();
        let kind = menu["type"].as_str().unwrap_or("").to_string();
        let title = menu["title"].as_str().unwrap_or("").to_string();
        let detail = self
            .device
            .menu_detail(ext, &kind, &id)
            .unwrap_or_else(|e| json!({"error": e.to_string()}));
        let mut children = Vec::new();
        // dynamic lists that only hold "goto:" entries are sub-menus (e.g. Gestión de dispositivos)
        let is_submenu_list = kind == "string list"
            || (kind.starts_with("dynamic list")
                && path.last().map(String::as_str) == Some("Habitaciones")
                && detail["menu"].as_array().is_some_and(|a| {
                    !a.is_empty()
                        && a.iter().all(|i| {
                            i["action"]
                                .as_str()
                                .is_none_or(|x| x.is_empty() || x.starts_with("goto:"))
                        })
                }));
        if is_submenu_list && depth < 8 && *count < 500 {
            for item in detail["menu"].as_array().cloned().unwrap_or_default() {
                let action = item["action"].as_str().unwrap_or("");
                let item_title = item["title"].as_str().unwrap_or("").to_string();
                if !action.starts_with("goto:")
                    || item_title.is_empty()
                    || unsafe_title(&item_title)
                {
                    continue;
                }
                // opening a screen is absolute (goto:N), so a lost answer can be retried from the parent
                let child = match self.retry(|| {
                    let r = self.device.menu_action(ext, &id, action);
                    if r.is_err() {
                        let _ = self.renavigate(ext, &path);
                    }
                    r
                }) {
                    Ok(c) => c,
                    Err(e) => {
                        tracing::warn!("crawl: cannot open {item_title}: {e}");
                        self.retry(|| self.renavigate(ext, &path))?;
                        continue;
                    }
                };
                let mut p = path.clone();
                p.push(item_title);
                children.push(self.crawl_node(ext, &child, p, depth + 1, count)?);
                let back = child["back"].as_str().unwrap_or("");
                let child_id = child["id"].as_str().unwrap_or("");
                let landed = if !back.is_empty() && back != "exit" {
                    self.device.menu_action(ext, child_id, back)
                } else {
                    self.device.menu_action(ext, "", "")
                };
                if landed.as_ref().ok().and_then(|l| l["id"].as_str()) != Some(id.as_str()) {
                    // lost answer or unexpected screen, so get back on track through the root
                    tracing::warn!(
                        "crawl: back from {child_id} did not land on {id}, re-navigating"
                    );
                    self.retry(|| self.renavigate(ext, &path))?;
                }
            }
        }
        Ok(
            json!({"id": id, "title": title, "type": kind, "path": path, "menu": menu, "detail": detail, "children": children}),
        )
    }

    /// Opens the menu at `path` (list of titles) starting from the root. Only follows "goto:"
    /// entries, so it never changes a setting.
    pub fn renavigate(&self, ext: bool, path: &[String]) -> Result<Value> {
        let mut cur = self.device.menu_action(ext, "", "")?;
        for title in path {
            let id = cur["id"].as_str().unwrap_or("").to_string();
            let kind = cur["type"].as_str().unwrap_or("string list").to_string();
            let list = self.device.menu_detail(ext, &kind, &id)?;
            let action = list["menu"]
                .as_array()
                .and_then(|a| a.iter().find(|i| i["title"].as_str() == Some(title)))
                .and_then(|i| i["action"].as_str())
                .ok_or_else(|| anyhow!("menu entry {title} not found"))?
                .to_string();
            // only open screens, because a title can also name a selection or a toggle, which would write
            if !action.starts_with("goto:") {
                bail!("menu entry {title} is not a screen");
            }
            cur = self.device.menu_action(ext, &id, &action)?;
        }
        Ok(cur)
    }
}
