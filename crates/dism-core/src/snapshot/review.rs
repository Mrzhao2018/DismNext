use super::{
    read_saved_tree, read_saved_value, write_snapshot, RegistrySnapshot, SavedRegTree,
    SavedRegValue, SnapshotManager, SnapshotRecord,
};
use anyhow::Result;
use serde::{Deserialize, Serialize};

/// Missing is an observed absence. An absent 'applied' field means that the
/// optimizer did not record a post-write state (old or interrupted snapshot).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RegistryState {
    Missing,
    Value {
        display: String,
        digest: String,
    },
    Tree {
        values: usize,
        subkeys: usize,
        digest: String,
    },
}

fn digest(value: &impl Serialize) -> Result<String> {
    let mut hasher = blake3::Hasher::new();
    serde_json::to_writer(&mut hasher, value)?;
    Ok(hasher.finalize().to_hex().to_string())
}

impl RegistryState {
    fn value(value: Option<&SavedRegValue>) -> Result<Self> {
        let Some(value) = value else {
            return Ok(Self::Missing);
        };
        let bytes = value.bytes.as_slice();
        let text = match (value.vtype.as_str(), bytes) {
            ("REG_DWORD", [a, b, c, d]) => u32::from_le_bytes([*a, *b, *c, *d]).to_string(),
            ("REG_QWORD", data) if data.len() == 8 => {
                u64::from_le_bytes(data.try_into().unwrap()).to_string()
            }
            ("REG_SZ" | "REG_EXPAND_SZ" | "REG_MULTI_SZ", data) if data.len().is_multiple_of(2) => {
                let chars: Vec<_> = data
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .take(128)
                    .map(|b| u16::from_le_bytes([b[0], b[1]]))
                    .collect();
                let s = String::from_utf16_lossy(&chars);
                format!(
                    "{:?}{}",
                    s.trim_end_matches('\0'),
                    if data.len() > 256 { "…" } else { "" }
                )
            }
            _ => {
                let head = &bytes[..bytes.len().min(24)];
                format!(
                    "{head:02X?}{} ({} B)",
                    if head.len() < bytes.len() { "…" } else { "" },
                    bytes.len()
                )
            }
        };
        Ok(Self::Value {
            display: format!("{} {text}", value.vtype),
            digest: digest(value)?,
        })
    }

    fn tree(tree: Option<&SavedRegTree>) -> Result<Self> {
        let Some(tree) = tree else {
            return Ok(Self::Missing);
        };
        Ok(Self::Tree {
            values: tree.values.len(),
            subkeys: tree.subkeys.len(),
            digest: digest(tree)?,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RestoreStatus {
    Unchanged,
    Ready,
    Conflict,
    Unverified,
}

#[derive(Debug, Serialize)]
pub struct RestoreEntry {
    pub key: String,
    pub value_name: Option<String>,
    pub sam: u32,
    pub previous: RegistryState,
    pub applied: Option<RegistryState>,
    pub current: RegistryState,
    pub status: RestoreStatus,
}

#[derive(Debug, Serialize)]
pub struct RestorePreview {
    pub fingerprint: String,
    pub entries: Vec<RestoreEntry>,
}

#[derive(Debug)]
pub enum RestoreReviewError {
    Changed,
    Conflict,
    Unverified,
}

impl std::fmt::Display for RestoreReviewError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Changed => "预览后快照或注册表发生变化，请重新预览。 / Snapshot or registry changed. Preview again.",
            Self::Conflict => "检测到后续修改，已阻止整份快照回滚。 / Later changes detected. Restore blocked.",
            Self::Unverified => "缺少修改后记录，请先预览并确认。 / No post-write record. Review and confirm this snapshot first.",
        })
    }
}

impl std::error::Error for RestoreReviewError {}

impl SnapshotRecord {
    fn current_state(&self) -> Result<RegistryState> {
        match self {
            Self::ValueState {
                key,
                value_name,
                sam,
                ..
            } => RegistryState::value(read_saved_value(key, value_name, *sam)?.as_ref()),
            Self::KeyTreeState { key, sam, .. } | Self::MissingKey { key, sam, .. } => {
                RegistryState::tree(read_saved_tree(key, *sam)?.as_ref())
            }
            Self::ShellRefresh(_) => unreachable!("notifications have no registry state"),
        }
    }

    fn preview(&self) -> Result<Option<RestoreEntry>> {
        let (key, value_name, sam, applied, previous) = match self {
            Self::ValueState {
                key,
                value_name,
                sam,
                previous,
                applied,
            } => (
                key,
                Some(value_name.clone()),
                sam,
                applied,
                RegistryState::value(previous.as_ref())?,
            ),
            Self::KeyTreeState {
                key,
                sam,
                previous,
                applied,
            } => (
                key,
                None,
                sam,
                applied,
                RegistryState::tree(previous.as_ref())?,
            ),
            Self::MissingKey { key, sam, applied } => {
                (key, None, sam, applied, RegistryState::Missing)
            }
            Self::ShellRefresh(_) => return Ok(None),
        };
        let current = self.current_state()?;
        let status = if current == previous {
            RestoreStatus::Unchanged
        } else {
            match applied {
                None => RestoreStatus::Unverified,
                Some(expected) if *expected == current => RestoreStatus::Ready,
                Some(_) => RestoreStatus::Conflict,
            }
        };
        Ok(Some(RestoreEntry {
            key: key.clone(),
            value_name,
            sam: *sam,
            previous,
            applied: applied.clone(),
            current,
            status,
        }))
    }
}

impl RestorePreview {
    pub(super) fn read(snapshot: &RegistrySnapshot) -> Result<Self> {
        let entries = snapshot
            .records
            .iter()
            .filter_map(|record| record.preview().transpose())
            .collect::<Result<Vec<_>>>()?;
        // Bind confirmation to the full snapshot and the observed registry, including
        // bytes omitted from the display and descendants of newly created keys.
        let fingerprint = digest(&(snapshot, &entries))?;
        Ok(Self {
            fingerprint,
            entries,
        })
    }

    pub fn has_changes(&self) -> bool {
        self.entries
            .iter()
            .any(|entry| entry.status != RestoreStatus::Unchanged)
    }

    pub(super) fn apply(&self, snapshot: &RegistrySnapshot) -> Result<()> {
        let records = snapshot
            .records
            .iter()
            .filter(|record| !matches!(record, SnapshotRecord::ShellRefresh(_)));
        for (record, entry) in records.rev().zip(self.entries.iter().rev()) {
            if entry.status == RestoreStatus::Unchanged {
                continue;
            }
            // Parent keys created by this operation have already lost their
            // child values at this point. restore_record removes only empty keys.
            if !matches!(record, SnapshotRecord::MissingKey { .. }) {
                let current = record.current_state()?;
                if current == entry.previous {
                    continue;
                }
                if current != entry.current {
                    return Err(RestoreReviewError::Changed.into());
                }
            }
            super::restore_record(record)?;
        }
        Ok(())
    }

    pub(super) fn validate(&self, review: Option<(&str, bool)>) -> Result<()> {
        if review.is_some_and(|(fingerprint, _)| fingerprint != self.fingerprint) {
            return Err(RestoreReviewError::Changed.into());
        }
        // A move may contain a source, destination and parent keys. Do not
        // apply half a move when any member of the batch has a conflict.
        if self
            .entries
            .iter()
            .any(|entry| entry.status == RestoreStatus::Conflict)
        {
            return Err(RestoreReviewError::Conflict.into());
        }
        if !matches!(review, Some((_, true)))
            && self
                .entries
                .iter()
                .any(|entry| entry.status == RestoreStatus::Unverified)
        {
            return Err(RestoreReviewError::Unverified.into());
        }
        Ok(())
    }
}

impl SnapshotManager {
    pub(crate) fn record_applied(&self, snapshot: &mut RegistrySnapshot) -> Result<()> {
        let mut completed = snapshot.clone();
        for record in &mut completed.records {
            if matches!(record, SnapshotRecord::ShellRefresh(_)) {
                continue;
            }
            let state = record.current_state()?;
            match record {
                SnapshotRecord::ValueState { applied, .. }
                | SnapshotRecord::KeyTreeState { applied, .. }
                | SnapshotRecord::MissingKey { applied, .. } => *applied = Some(state),
                SnapshotRecord::ShellRefresh(_) => unreachable!(),
            }
        }
        write_snapshot(&self.snapshot_path(&completed.id), &completed)?;
        *snapshot = completed;
        Ok(())
    }

    pub fn preview_restore(&self, id: &str) -> Result<RestorePreview> {
        let _mutation = self.lock_mutation()?;
        RestorePreview::read(&self.load(id)?)
    }

    /// Non-interactive callers can only restore verified, conflict-free snapshots.
    pub fn restore(&self, id: &str) -> Result<RegistrySnapshot> {
        self.restore_checked(id, None)
    }

    pub fn restore_reviewed(
        &self,
        id: &str,
        fingerprint: &str,
        allow_unverified: bool,
    ) -> Result<RegistrySnapshot> {
        self.restore_checked(id, Some((fingerprint, allow_unverified)))
    }
}
