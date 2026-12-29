use crate::err;
use serde_json::Value;
use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use uuid::Uuid;

pub(crate) const CANCELLED: &str = "Background operation cancelled";

// This registry must not share the Library mutex: cancellation needs to
// reach a worker while it holds the index lock to scan or read a large file.
#[derive(Clone, Default)]
pub(crate) struct Jobs(Arc<Mutex<HashMap<Uuid, Arc<AtomicBool>>>>);

pub(crate) struct Job {
    jobs: Jobs,
    pub(crate) id: Uuid,
    stop: Arc<AtomicBool>,
}

impl Jobs {
    pub fn start(&self, request: &Value) -> Result<Job, String> {
        let id = match request["job"].as_str() {
            Some(s) => Uuid::parse_str(s).map_err(err)?,
            None => Uuid::new_v4(),
        };
        self.register(id)
    }

    #[cfg(test)]
    pub fn is_empty(&self) -> bool {
        self.0.lock().unwrap().is_empty()
    }

    pub fn register(&self, id: Uuid) -> Result<Job, String> {
        let stop = Arc::new(AtomicBool::new(false));
        let mut running = self.0.lock().map_err(err)?;
        if running.contains_key(&id) {
            return Err("Duplicate background operation".into());
        }
        running.insert(id, stop.clone());
        Ok(Job {
            jobs: self.clone(),
            id,
            stop,
        })
    }

    pub fn cancel(&self, id: Uuid) -> Result<(), String> {
        if let Some(stop) = self.0.lock().map_err(err)?.get(&id) {
            stop.store(true, Ordering::Relaxed);
        }
        Ok(())
    }
}

impl Job {
    pub fn check(&self) -> Result<(), String> {
        if self.stop.load(Ordering::Relaxed) {
            return Err(CANCELLED.into());
        }
        Ok(())
    }

    pub fn flag(&self) -> &AtomicBool {
        self.stop.as_ref()
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        if let Ok(mut running) = self.jobs.0.lock() {
            running.remove(&self.id);
        }
    }
}
