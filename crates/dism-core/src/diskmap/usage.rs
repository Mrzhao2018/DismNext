//! Independent NTFS rankings from the same walk as the logical report.
//! Only links whose names have not all been encountered escape a subtree.
//! Charge them once at the lowest common ancestor, never to whichever
//! Rayon worker happened to open the file first.
use super::*;
use crate::disk_allocation::FileAllocation;
use crate::duplicate_recycle::FileIdentity;
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_COMPRESSED, FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS,
    FILE_ATTRIBUTE_RECALL_ON_OPEN, FILE_ATTRIBUTE_SPARSE_FILE,
};

const SAMPLE_LIMIT: usize = 16;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct NodeUsage {
    pub logical_bytes: u64,
    /// Referred to here but charged at a higher level (included at the scan root).
    pub shared_bytes: u64,
    pub shared_files: usize,
    pub sparse_files: usize,
    pub compressed_files: usize,
    pub offline_entries: usize,
    pub reparse_entries: usize,
    pub unmeasured_files: usize,
    pub unreadable_entries: usize,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SkipKind {
    Offline,
    Reparse,
    Unreadable,
    Unmeasured,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SkippedEntry {
    pub path: String,
    pub kind: SkipKind,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AllocatedView {
    /// size_bytes in this tree and in extensions is charged allocation.
    pub tree: DiskTreeNode,
    pub extensions: Vec<ExtensionStat>,
    /// Entries keep logical size_bytes and are ranked by allocated_bytes.
    pub largest_files: Vec<LargeFileEntry>,
    pub linked_bytes: u64,
    pub linked_files: usize,
    pub skipped_samples: Vec<SkippedEntry>,
}

pub(super) fn skip_kind(attributes: u32) -> Option<SkipKind> {
    if attributes
        & (FILE_ATTRIBUTE_OFFLINE
            | FILE_ATTRIBUTE_RECALL_ON_OPEN
            | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS)
        != 0
    {
        Some(SkipKind::Offline)
    } else if attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        Some(SkipKind::Reparse)
    } else {
        None
    }
}

struct SharedFile {
    path: PathBuf,
    size: u64,
    attributes: u32,
    allocation: FileAllocation,
    seen: u32,
}

#[derive(Default)]
pub(super) struct Usage {
    stats: NodeUsage,
    charged: u64,
    children: Vec<DiskTreeNode>,
    omitted: OmittedChildren,
    pending: HashMap<FileIdentity, SharedFile>,
    linked_bytes: u64,
    linked_files: usize,
    aliases: usize,
    here_bytes: u64,
    here_files: usize,
    exts: HashMap<String, (u64, usize)>,
    top: LargestFiles,
    skipped: Vec<SkippedEntry>,
}

impl Usage {
    pub(super) fn skip(&mut self, path: &Path, kind: SkipKind) {
        match kind {
            SkipKind::Unreadable => self.stats.unreadable_entries += 1,
            SkipKind::Unmeasured => self.stats.unmeasured_files += 1,
            SkipKind::Reparse => self.stats.reparse_entries += 1,
            SkipKind::Offline => self.stats.offline_entries += 1,
        }
        if self.skipped.len() < SAMPLE_LIMIT {
            self.skipped.push(SkippedEntry {
                path: path.to_string_lossy().into_owned(),
                kind,
            });
        }
    }

    pub(super) fn file(
        &mut self,
        path: &Path,
        size: u64,
        attributes: u32,
        visible: bool,
    ) -> Option<(u64, u32)> {
        let sparse = usize::from(attributes & FILE_ATTRIBUTE_SPARSE_FILE != 0);
        let compressed = usize::from(attributes & FILE_ATTRIBUTE_COMPRESSED != 0);
        self.stats.sparse_files += sparse;
        self.stats.compressed_files += compressed;
        let allocation = AllocationScan::measure_file_with_links(path, attributes);
        let measurement = allocation.as_ref().map(|a| (a.bytes, a.link_count));
        if let Some(a) = allocation {
            if let Some(id) = a.linked {
                self.link(
                    id,
                    SharedFile {
                        path: path.to_owned(),
                        size,
                        attributes,
                        allocation: a,
                        seen: 1,
                    },
                );
                return measurement;
            }
            self.charge(path, size, attributes, &a);
        } else {
            self.skip(path, SkipKind::Unmeasured);
        }
        let amount = measurement.map_or(0, |(bytes, _)| bytes);
        if visible && (size != 0 || amount > 0 || measurement.is_none()) {
            if self.children.len() >= MAX_CHILDREN_PER_NODE
                && self
                    .children
                    .last()
                    .is_some_and(|child| amount < child.size_bytes)
            {
                self.omitted.count += 1;
                self.omitted.file_count += 1;
                self.omitted.size_bytes = self.omitted.size_bytes.saturating_add(amount);
            } else {
                self.push(DiskTreeNode {
                    path: path.to_string_lossy().into_owned(),
                    name: path
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into_owned(),
                    is_dir: false,
                    is_aggregate: false,
                    is_cache_hint: false,
                    aggregate_count: 0,
                    size_bytes: amount,
                    file_count: 1,
                    dir_count: 0,
                    ext: Some(extension_label(&normalized_extension(path))),
                    children: Vec::new(),
                    usage: Some(NodeUsage {
                        logical_bytes: size,
                        sparse_files: sparse,
                        compressed_files: compressed,
                        unmeasured_files: usize::from(measurement.is_none()),
                        ..Default::default()
                    }),
                });
            }
        }
        measurement
    }

    // Insertion only changes a bounded, sorted list of visible children.
    fn push(&mut self, node: DiskTreeNode) {
        let pos = self.children.partition_point(|n| {
            n.size_bytes > node.size_bytes
                || (n.size_bytes == node.size_bytes && n.path <= node.path)
        });
        self.children.insert(pos, node);
        if self.children.len() > MAX_CHILDREN_PER_NODE {
            let node = self.children.pop().unwrap();
            self.omitted.size_bytes = self.omitted.size_bytes.saturating_add(node.size_bytes);
            self.omitted.file_count += node.file_count;
            self.omitted.dir_count += node.dir_count + usize::from(node.is_dir);
            self.omitted.count += 1;
        }
    }

    fn charge(&mut self, path: &Path, size: u64, attributes: u32, a: &FileAllocation) {
        self.charged = self.charged.saturating_add(a.bytes);
        let ext = normalized_extension(path);
        add_extension(&mut self.exts, &ext, a.bytes, 1);
        if a.bytes > 0 && self.top.accepts(a.bytes) {
            let entry = LargeFileEntry::new(
                path.to_string_lossy().into_owned(),
                path.file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned(),
                extension_label(&ext),
                size,
                attributes,
                Some((a.bytes, a.link_count)),
            );
            self.top.insert_by(entry, a.bytes);
        }
    }

    fn charge_link(&mut self, item: SharedFile) {
        self.linked_bytes += item.allocation.bytes;
        self.linked_files += 1;
        self.here_bytes += item.allocation.bytes;
        self.here_files += 1;
        self.charge(&item.path, item.size, item.attributes, &item.allocation);
    }

    fn link(&mut self, id: FileIdentity, mut new: SharedFile) {
        if let Some(mut previous) = self.pending.remove(&id) {
            self.aliases += 1;
            if previous.path < new.path {
                std::mem::swap(&mut previous, &mut new);
            }
            new.seen += previous.seen;
            new.allocation.link_count = new
                .allocation
                .link_count
                .max(previous.allocation.link_count);
        }
        if new.seen >= new.allocation.link_count {
            self.charge_link(new);
        } else {
            self.pending.insert(id, new);
        }
    }

    pub(super) fn merge(&mut self, mut child: Self, node: &RawNode, visible: bool) {
        if visible {
            let tree = child.node(node, false);
            if tree.is_dir
                || tree.size_bytes > 0
                || tree
                    .usage
                    .as_ref()
                    .is_some_and(|s| s.unreadable_entries > 0)
            {
                self.push(tree);
            }
        }
        self.charged = self.charged.saturating_add(child.charged);
        self.linked_bytes += child.linked_bytes;
        self.linked_files += child.linked_files;
        self.aliases += child.aliases;
        self.stats.offline_entries += child.stats.offline_entries;
        self.stats.reparse_entries += child.stats.reparse_entries;
        self.stats.unreadable_entries += child.stats.unreadable_entries;
        self.stats.unmeasured_files += child.stats.unmeasured_files;
        self.stats.sparse_files += child.stats.sparse_files;
        self.stats.compressed_files += child.stats.compressed_files;
        self.skipped.extend(
            child
                .skipped
                .into_iter()
                .take(SAMPLE_LIMIT - self.skipped.len()),
        );
        for (ext, (bytes, count)) in child.exts {
            add_extension(&mut self.exts, &ext, bytes, count);
        }
        self.top.merge(child.top);
        if self.pending.len() < child.pending.len() {
            std::mem::swap(&mut self.pending, &mut child.pending);
        }
        for (id, item) in child.pending {
            self.link(id, item);
        }
    }

    fn node(&mut self, raw: &RawNode, root: bool) -> DiskTreeNode {
        let mut usage = self.stats.clone();
        usage.logical_bytes = raw.size_bytes;
        usage.shared_bytes = self.pending.values().map(|f| f.allocation.bytes).sum();
        usage.shared_files = self.pending.len();
        if root {
            // Remaining names are on the volume but outside the observed tree.
            let mut unresolved: Vec<_> = std::mem::take(&mut self.pending).into_values().collect();
            unresolved.sort_unstable_by(|a, b| a.path.cmp(&b.path));
            for item in unresolved {
                self.charge_link(item);
            }
        }
        let mut children = std::mem::take(&mut self.children);
        if raw.is_dir && (!children.is_empty() || !raw.children.is_empty()) {
            if self.here_files > 0 {
                children.push(DiskTreeNode {
                    name: "Shared hard links".into(),
                    path: raw.path.clone(),
                    is_dir: false,
                    is_aggregate: true,
                    is_cache_hint: false,
                    aggregate_count: self.here_files,
                    size_bytes: self.here_bytes,
                    file_count: self.here_files,
                    dir_count: 0,
                    ext: Some("(shared)".into()),
                    children: Vec::new(),
                    usage: None,
                });
                children.sort_by_key(|node| Reverse(node.size_bytes));
            }
            if self.omitted.count > 0 {
                children.push(self.omitted.aggregate(&raw.path));
            }
        }
        DiskTreeNode {
            name: raw.name.clone(),
            path: raw.path.clone(),
            is_dir: raw.is_dir,
            is_cache_hint: raw.is_dir && is_cache_folder_name(&raw.name, &raw.path),
            is_aggregate: false,
            aggregate_count: 0,
            size_bytes: self.charged,
            file_count: raw.file_count,
            dir_count: raw.dir_count,
            ext: raw.ext.clone(),
            children,
            usage: Some(usage),
        }
    }

    pub(super) fn finish(mut self, raw: &RawNode) -> (DiskAllocation, AllocatedView) {
        let tree = self.node(raw, true);
        let summary = DiskAllocation::Measured {
            allocated_bytes: self.charged,
            hard_link_aliases: self.aliases,
            unmeasured_files: self.stats.unmeasured_files,
            unreadable_entries: self.stats.unreadable_entries,
        };
        (
            summary,
            AllocatedView {
                tree,
                extensions: rank_extensions(self.exts),
                largest_files: self.top.into_ranked_entries(),
                linked_bytes: self.linked_bytes,
                linked_files: self.linked_files,
                skipped_samples: self.skipped,
            },
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::os::windows::io::AsRawHandle;
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::System::{Ioctl::FSCTL_SET_SPARSE, IO::DeviceIoControl};

    // Each fixture is new, never an existing directory supplied by the caller.
    fn fixture(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("dn-usage-{name}-{}", std::process::id()));
        fs::create_dir(&path).unwrap();
        path
    }

    #[test]
    fn sparse_files_do_not_crowd_real_data_out_of_any_ranking() {
        let root = fixture("sparse");
        let mut io_result = 0;
        for i in 0..MAX_LARGEST_FILES + 1 {
            let f = fs::File::create(root.join(format!("{i}.virtual{i}"))).unwrap();
            let ok = unsafe {
                DeviceIoControl(
                    f.as_raw_handle(),
                    FSCTL_SET_SPARSE,
                    null(),
                    0,
                    null_mut(),
                    0,
                    &mut io_result,
                    null_mut(),
                )
            };
            assert_ne!(ok, 0, "{}", std::io::Error::last_os_error());
            f.set_len(256 * 1024).unwrap();
        }
        fs::write(root.join("real.payload"), vec![15; 16384]).unwrap();
        let (report, _) = analyze_with_capture(&root, 1, true, None).unwrap();
        let data = report.allocated_view.unwrap();
        assert!(report
            .tree
            .children
            .iter()
            .all(|n| n.name != "real.payload"));
        assert!(report
            .largest_files
            .iter()
            .all(|n| n.name != "real.payload"));
        assert!(report.extensions.iter().all(|n| n.ext != ".payload"));
        assert_eq!(data.tree.children[0].name, "real.payload");
        assert_eq!(data.extensions[0].ext, ".payload");
        assert_eq!(data.largest_files[0].name, "real.payload");
        let usage = data.tree.usage.as_ref().unwrap();
        assert_eq!(usage.sparse_files, MAX_LARGEST_FILES + 1);
        assert_eq!(usage.logical_bytes, report.total_bytes);
        assert_eq!(
            data.tree.size_bytes,
            data.tree.children.iter().map(|n| n.size_bytes).sum::<u64>()
        );
        assert_eq!(
            data.tree.size_bytes,
            data.extensions.iter().map(|n| n.size_bytes).sum::<u64>()
        );
        assert!(data.tree.size_bytes > 0 && data.tree.size_bytes < report.total_bytes);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn shared_data_is_charged_at_the_common_parent_and_external_links_only_at_root() {
        let base = fixture("shared");
        let root = base.join("inside");
        let group = root.join("group");
        let a = group.join("a");
        let b = group.join("b");
        fs::create_dir_all(&a).unwrap();
        fs::create_dir_all(&b).unwrap();
        let original = a.join("first.bin");
        fs::write(&original, vec![4; 8192]).unwrap();
        fs::hard_link(&original, b.join("second.alias")).unwrap();
        fs::hard_link(&original, b.join("third.alias")).unwrap();
        let other = b.join("outside.txt");
        fs::write(&other, vec![7; 16384]).unwrap();
        fs::hard_link(&other, base.join("external")).unwrap();
        for threads in [1, 4] {
            let report = rayon::ThreadPoolBuilder::new()
                .num_threads(threads)
                .build()
                .unwrap()
                .install(|| analyze_path_with_options(&root, 3, true, None).unwrap());
            let DiskAllocation::Measured {
                allocated_bytes,
                hard_link_aliases,
                ..
            } = report.allocation.unwrap()
            else {
                panic!()
            };
            let view = report.allocated_view.unwrap();
            assert_eq!(hard_link_aliases, 2);
            assert_eq!(view.linked_files, 2);
            assert_eq!(view.largest_files.len(), 2);
            assert_eq!(view.linked_bytes, allocated_bytes);
            assert_eq!(view.tree.size_bytes, allocated_bytes);
            assert_eq!(
                view.extensions.iter().map(|e| e.size_bytes).sum::<u64>(),
                allocated_bytes
            );
            assert!(view.extensions.iter().any(|e| e.ext == ".bin"));
            assert!(view.extensions.iter().all(|e| e.ext != ".alias"));
            let file = view
                .largest_files
                .iter()
                .find(|f| f.name == "first.bin")
                .unwrap();
            let inner = file.allocated_bytes.unwrap();
            assert_eq!(file.link_count, Some(3));
            let outside = allocated_bytes - inner;
            let sub = view
                .tree
                .children
                .iter()
                .find(|n| n.name == "group")
                .unwrap();
            assert_eq!(sub.size_bytes, inner);
            assert_eq!(sub.usage.as_ref().unwrap().shared_bytes, outside);
            assert_eq!(view.tree.usage.as_ref().unwrap().shared_files, 1);
            assert_eq!(
                sub.children
                    .iter()
                    .find(|n| n.is_aggregate)
                    .unwrap()
                    .size_bytes,
                inner
            );
            assert_eq!(
                view.tree
                    .children
                    .iter()
                    .find(|n| n.is_aggregate)
                    .unwrap()
                    .size_bytes,
                outside
            );
            assert!(sub
                .children
                .iter()
                .filter(|n| n.is_dir)
                .all(|n| n.size_bytes == 0));
            assert_eq!(report.total_bytes, 3 * 8192 + 16384);
        }
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn exclusions_are_distinct_and_samples_are_bounded() {
        assert_eq!(
            skip_kind(FILE_ATTRIBUTE_REPARSE_POINT),
            Some(SkipKind::Reparse)
        );
        for flag in [
            FILE_ATTRIBUTE_OFFLINE,
            FILE_ATTRIBUTE_RECALL_ON_OPEN,
            FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS,
        ] {
            assert_eq!(
                skip_kind(flag | FILE_ATTRIBUTE_REPARSE_POINT),
                Some(SkipKind::Offline)
            );
        }
        assert_eq!(
            skip_kind(FILE_ATTRIBUTE_SPARSE_FILE | FILE_ATTRIBUTE_COMPRESSED),
            None
        );
        let path = Path::new("unavailable");
        let mut u = Usage::default();
        for _ in 0..SAMPLE_LIMIT + 3 {
            u.skip(path, SkipKind::Unreadable);
        }
        u.skip(path, SkipKind::Unmeasured);
        assert_eq!(u.skipped.len(), SAMPLE_LIMIT);
        assert_eq!(u.stats.unreadable_entries, SAMPLE_LIMIT + 3);
        assert_eq!(u.stats.unmeasured_files, 1);
        assert_eq!(u.charged, 0);
    }
}
