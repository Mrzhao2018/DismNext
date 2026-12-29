# DismNext

DismNext 是面向 Windows 11 的本地系统维护工具。你可以用它找出磁盘空间的去向、预览清理规则会处理哪些文件，也可以管理系统设置，并通过注册表快照撤销已记录的修改。

[![Windows CI](https://github.com/Mrzhao2018/DismNext/actions/workflows/windows-ci.yml/badge.svg?branch=main)](https://github.com/Mrzhao2018/DismNext/actions/workflows/windows-ci.yml)

## 快速开始

### 下载运行

在 [GitHub Releases](https://github.com/Mrzhao2018/DismNext/releases/latest) 下载 Windows x64 版本。

| 文件 | 用途 |
| --- | --- |
| `DismNext-*-win64-portable.exe` | 单文件桌面版，内置界面和规则库，下载后可直接运行。 |
| `dism-cli-*-win64.exe` | 独立命令行和 MCP 入口，在 PowerShell 中运行。 |
| `DismNext-*-win64-bundle.zip` | 包含桌面版、CLI 和 MCP 配置示例的完整压缩包。 |
| `SHA256SUMS.txt` | 校验发布文件的 SHA-256。 |

桌面版启动本地服务，默认地址为 `http://127.0.0.1:9527`，并尝试用 Microsoft Edge 的应用模式打开界面。需要使用 `main` 上的最新功能时，可以从源码构建。

同一 Windows 用户和权限级别下，再次启动同端口的桌面版会用已有进程打开界面。关闭所有界面后，桌面版会等待后台任务结束再退出。`--no-window` 启动的服务会持续运行。

### 界面与快捷操作

- 在「系统概览」点击「开始扫描」会打开空间回收并开始只读扫描。点击「查看规则」可以先检查规则范围。右侧系统盘卡片可进入空间分析。
- 按 `Ctrl+K` 搜索功能，使用方向键选择，按 `Enter` 打开，按 `Esc` 关闭。可直接搜索「查重」「开发环境缓存」「应用深度清理」「SDK」或「WindowsApps」。
- 点击左下角的「界面设置」切换中英文、浅色或深色主题，以及标准、大、特大三档文字。点击右上角的权限标识可查看系统版本和管理员重启入口。
- 导航栏支持收起，小窗口下会自动精简。极窄时可从左上角菜单打开导航和界面设置。

### 从源码构建

准备 Windows、Rust stable（MSVC 工具链）、带 Windows SDK 的 Visual Studio C++ Build Tools，以及 Node.js 22.13 或更新的 22.x 版本。然后在仓库根目录运行以下命令。

```powershell
Push-Location ui
npm ci --no-audit
npm run build
Pop-Location

cargo build --release --workspace --locked
.\target\release\dism-app.exe
```

先构建前端，让 Rust 构建过程把 `ui/dist` 打包进桌面 EXE。输出位于 `target/release/`，其中 `dism-app.exe` 启动桌面界面，`dism-cli.exe` 提供命令行和 MCP。

如果想自己在浏览器中打开界面，可用 `.\target\release\dism-app.exe --no-window` 启动服务，再打开终端输出的完整会话链接。调用本地 API 时，在 `X-DismNext-Token` 请求头中传入链接里的 `token`。每次启动都会生成新令牌，提权后请在新开的管理员窗口继续。默认端口被占用时，可用 `--port` 指定一个可用端口。

使用 Vite 开发时，以标准用户运行 `cargo run -p dism-app -- --no-window --dev-origin`，然后把终端输出链接的 `#token=…` 附到 Vite 页面地址 `http://127.0.0.1:5173/`。默认使用内嵌规则库。可用 `--catalog` 指定受信任的外部规则库，或用 `--ui-dir` 托管受信任的已构建前端。

桌面端的提权按钮适用于内嵌界面和规则库。若需要在管理员会话使用外部规则库或界面，请确认文件可信后，从管理员终端直接启动并指定路径。

管理员窗口使用系统安装的 Microsoft Edge WebView2 Runtime。v2.8.1 起，每次启动在系统的 ProgramData 下新建独立临时目录，让当前账户的 WebView2 能写入浏览数据。主程序退出时会尝试移除本次目录。再次启动同权限的桌面端会唤回已有窗口。

管理员窗口只接受当前 Windows 账户及会话中的系统 WebView2 进程。宿主为页面请求分配短时、单次有效的凭证。执行清理、卸载和修改系统设置等操作时，还需在「DismNext · 管理员操作确认」原生窗口核对目标，默认选择「否」。若旧版启动时提示无法创建 `Program Files` 下的 `EBWebView` 数据目录，请退出旧版，改用 v2.8.1 或更新版本，无需修改系统目录权限。

v2.8.2 起，管理员窗口启动或唤回失败时会按失败阶段提供排查建议。可根据提示检查本地端口、系统级 WebView2 Runtime 或临时数据目录。反馈问题时请附上提示中的错误代码，避免分享包含会话令牌的链接。

## 能做什么

| 功能 | 你可以用它做什么 |
| --- | --- |
| 空间回收 | 扫描系统临时文件和应用缓存，按规则预览，查看占用或受保护的文件。支持自定义规则、排除项、Dry Run 和跨规则目标去重。 |
| 开发环境 | 单独扫描 npm、pnpm、Cargo、pip 和 Go 缓存。每条规则都需要手动勾选，可以先模拟清理并查看影响。 |
| 开发组件 | 按版本和架构查看 Windows SDK、Python、.NET 和 CUDA / cuDNN 的实际占用，核对安装路径和对应的卸载项。 |
| WindowsApps | 按包家族汇总应用本体、当前用户数据和更新包，查看并存版本、独占空间、注册状态及依赖。可用 WinDirStat 的 CSV 补充包名。 |
| 应用深度清理 | 扫描 14 条应用缓存规则和已验证的 PowerToys 旧安装包，单独列出 NVIDIA、Codex 和 PowerToys 需要保留的更新文件。 |
| 磁盘分析 | 按逻辑大小或 NTFS 实际占用查看目录、树图、文件类型和大文件排名。可核对硬链接归属、跳过原因和对应的清理规则或管理入口。 |
| 空间变化 | 在本机记录扫描结果，按大小查看增长和减少的目录、新上榜的大文件和目录趋势，导出 Markdown 对比报告。 |
| 重复文件 | 用 BLAKE3 按内容找出重复文件，每个硬链接文件只计一次。回收前重新核对文件，批量移入回收站并逐项显示结果。 |
| 系统优化 | 查看和应用 Windows 设置，记录相关注册表修改的快照，并从快照历史执行回滚。 |
| 应用与系统管理 | 查看启动项来源和目标签名，管理启动项、服务、计划任务、AppX/MSIX 和 Windows 可选功能。支持 Win32 应用卸载、残留扫描与批量回收，以及第三方驱动枚举和备份。 |
| 系统急救与报告 | 查看或创建系统还原点，运行 DISM 和 SFC 检查或修复，只读查看离线 WIM 的镜像索引与系统挂载记录，并将健康报告导出为 Markdown 或 HTML。 |

第一次清理时，可以按 **扫描 → 勾选规则 → 模拟清理 → 核对清理 → 确认执行清理** 的顺序操作。桌面端只处理确认窗口核对时记录的目标，已变更、移走或被占用的目标会跳过。清理计划一次有效，超过 5 分钟需重新核对。部分系统级清理、驱动和注册表操作需要管理员权限。普通清理规则可能直接删除文件，注册表快照用于恢复其记录的注册表修改。

首页的候选文件大小和清理页的「全部候选」汇总各盘命中的目标。「推荐项」只统计 L3 非系统任务，健康报告也按这部分大小计算清理相关扣分。「已勾选」按当前选择统计。每组分别去重，不能相加。系统盘占用环只反映磁盘读数。执行后可以对照各盘已处理的文件大小和系统盘可用空间的实测变化。移入回收站的文件仍占用空间，其他程序的读写也会影响实测结果。

通用临时文件规则默认清理至少 7 天未修改的文件，可在规则库中通过 `min_age_days` 调整。回收站、Windows 事件日志、浏览器旧版回滚文件和磁盘检查恢复文件需要手动勾选。

从 v2.8.2 起，Windows Installer 安装缓存和基线缓存（`clean-016`、`clean-060`）只供查看。即使某个 MSI 或 MSP 没有匹配到注册表引用，后续修复、升级或卸载应用时仍可能需要它。未能完整读取目录或注册表时，界面会提示数据不完整。两条规则都不计入清理候选，磁盘分析和查重也会阻止回收系统 Installer 目录中的文件。

清理扫描进度按目标去重。同一文件被多个规则命中时，即使后续规则还需要核实它是否被占用，也只计一次。

DISM、SFC、CompactOS 和 Windows 可选功能操作会在后台运行。桌面顶部显示进度和实时输出。在同一桌面服务进程内刷新或重开窗口，界面会自动接回正在运行的维护任务。连接短暂中断时会重试查询，避免重复启动操作。服务进程退出后无法续接。

取消维护任务后，Windows 已应用的更改会保留。重置 Windows 更新缓存、清空打印队列和重建图标缓存时，程序会在删除前检查取消请求。前两项操作结束或取消后，会尝试重新启动原本正在运行的服务。已经删除的文件不会自动恢复。维护结束后需重新核对普通清理计划。

应用系统优化预设时，注册表更改记录在一份批量快照中，可以从快照历史一次撤销。批量写入失败时会尝试恢复变更前的状态。依赖不可回滚命令的优化项可单独执行，批量预设和导出的配置只包含支持批量撤销的操作。

从 v2.2.1 起，回滚预览会比较原值、优化后状态与当前状态。已恢复原值的记录会跳过。任一项存在后续修改时，程序会阻止整份快照回滚，避免只恢复关联设置的一部分。预览后快照或注册表发生变化，需要重新核对。旧快照和缺少优化后记录的快照无法判断冲突，请核对差异后再勾选覆盖确认。

回收卸载残留前，桌面端会复核目录及其内容。已变更、被移走或包含重定向的目录会跳过，批量结果会列出每项状态及原因。

按用户安装的 Win32 应用，请在标准权限窗口卸载。驱动备份请选择新的本地目录，每次备份会生成独立的清单和恢复脚本。

从磁盘分析回收普通文件或目录时，确认窗口会核对所选目标并显示当前逻辑大小。自扫描后发生变化的目标需要重新扫描，确认后跳过的项目仍保留在扫描统计中。

切换页面时，空间分析、空间回收和应用卸载管理会保留已加载的结果及正在运行的扫描。主题、语言、文字大小和导航栏折叠偏好会保存在浏览器中，首次使用时主题跟随系统设置。

## 应用深度清理

打开「空间回收 → 应用深度清理」后先扫描。点击规则可预览文件，手动勾选后可以模拟清理、核对并确认。常规、开发和应用三个范围分别保存勾选。重新扫描专项会清空该范围的选择，专项结果不会替换首页全量扫描的统计。

### 可手动选择的缓存

在「空间回收」按名称搜索以下规则，退出对应应用后先预览文件。以下规则均为 L1，需要手动勾选。只处理至少 7 天未修改的单链接普通文件，保留目录、重解析点和近期文件。核对后又被占用、更改或新增硬链接的文件会跳过。

| 规则 | 扫描范围 |
| --- | --- |
| `clean-098`、`clean-099` | NVIDIA 的 LocalLow 下 DXCache 和 Roaming 下 ComputeCache。清理后游戏或计算任务可能需要重新编译。 |
| `clean-100` | Codex 桌面版在默认配置及 codex-browser-app 分区下的网页缓存。保留会话、插件、运行时和更新包。 |
| `clean-101` 至 `clean-104` | Steam、百度网盘、小黑盒加速器、Unity Hub 的网页缓存。 |
| `clean-106` 至 `clean-112` | ichat、豆包、QQ 频道、Obsidian、Cherry Studio、EA Desktop 和 Paradox 启动器的网页缓存。 |

网页缓存只扫描指定应用下的 `Cache`、`Code Cache` 和 `GPUCache`，排除 Cookie、历史、登录信息和本地数据库等文件。清理后再次打开页面可能需要下载资源。

### 安装包与运行时

从 v2.6.1 起，常规清理中的 `clean-080` 改为手动选择，仅处理 `%LOCALAPPDATA%\SquirrelTemp\SquirrelSetup.log` 这一处至少 7 天未修改的旧日志。该规则不再扫描 `*-updater` 目录，保留待安装的更新包、安装程序、更新状态和分块映射文件。

`clean-105` 仅处理当前用户 `%LOCALAPPDATA%\Microsoft\PowerToys\Updates` 顶层的旧版 x64 用户安装包。安装包必须至少 30 天未修改，版本严格低于本机用户版主程序。程序会检查文件名、版本资源、产品信息、微软签名、文件占用与硬链接。确认前主程序或安装包被替换时会跳过。此规则也是 L1，清理后如需降级可能需要重新下载。

扫描后点击「更新包与运行时」查看只读清单。清单占用按文件长度统计，同一文件的硬链接只计一次，不计入清理候选量。

- NVIDIA App 的驱动和应用更新按下载目录标识与对应解包目录合并，显示包版本和已安装版本。
- Codex 运行时按安装包文件名与当前用户注册的同架构运行时对比。注册版本不能证明旧包已无用途，所有运行时包及已暂存的 `prepared.msix` 都保留。
- PowerToys 未满足清理条件的安装包只在清单中展示。版本提示仅供参考。遇到无法读取的位置时，清单可能只显示部分结果。

## WindowsApps 多版本管理

进入「应用卸载管理 → WindowsApps」，点击「扫描 WindowsApps」。列表按已测占用从大到小排列。点击「多版本」或搜索应用，展开一行即可核对架构、路径、依赖该版本的包和各版本独占大小。扫描可以取消。

程序检查本机原生 `Program Files\WindowsApps` 下的主包和框架等版本目录。包名与发布者 ID 相同的包合并展示。只有相同架构下的不同版本才会标记为多版本。语言资源、缩放资源和捆绑包目录不单独列为应用版本。其他磁盘的应用库和 `Windows\SystemApps` 不在本次统计范围内。

标准权限可能无法列出整个目录。可点击「从 CSV 补充扫描」选择 WinDirStat 导出的 UTF-8 CSV。页面在本地分段读取，向本机扫描任务仅传入最多 4096 个符合格式的包目录名。程序在固定安装位置重新核实目录并测量文件，不采用 CSV 中的大小或路径执行操作。快照里已经消失的包会跳过。其他用户和暂存状态仅在有相应权限且能核实的情况下显示，不会自动提权或更改目录权限。

| 统计项 | 计算范围 |
| --- | --- |
| 应用本体 | 每个版本的安装目录。版本独占量只计入所有硬链接均在该目录内的文件。 |
| 用户数据 | 当前用户 `%LOCALAPPDATA%\Packages\<包家族>` 下的文件，多个版本和架构共用一份统计，扣除下列更新包。 |
| 更新包 | `LocalCache\windows-updates` 和已识别的 Codex 运行时暂存目录顶层的 AppX、MSIX 及对应捆绑安装包。 |

版本大小单独统计，分类与总量跨目录去重。部分可读时仅汇总实测数据，横线表示未知。独占空间不能用来预测卸载收益。更新包可能与「应用深度清理」的只读清单重合，请勿重复相加。

「核对卸载」仅对可核实的当前用户应用开放，先显示匹配的完整包名和确认窗口。提交时会重新核对系统注册与依赖信息。共享框架、被依赖的包、系统保护项、已暂存的包和无法确认身份的版本均不提供此操作。卸载通过 Windows 的 `Remove-AppxPackage` 针对当前用户执行。扫描和导入不会卸载应用，也不会直接删除 WindowsApps 文件。

## 开发组件管理

进入「应用卸载管理 → 开发组件」，点击「扫描开发组件」。扫描只读取本机信息，可随时取消。点击分类卡片筛选，或按名称、版本、架构和路径搜索。展开一行可以核对安装路径、关联的桌面软件和管理建议。

| 组件 | 统计范围 | 变更前建议核对 |
| --- | --- | --- |
| Windows SDK | 统计 Windows Kits 10 下的版本专属目录。同一构建号的多条维护记录合并展示，保留各自的卸载项。 | 项目中的 `WindowsTargetPlatformVersion` 和构建工具要求。 |
| Python | 结合 PythonCore 注册信息、标准安装目录和解释器文件识别正式版 Python，不单独枚举 Conda 和虚拟环境。 | 脚本、项目和虚拟环境依赖的基础解释器。 |
| .NET SDK | 统计 `dotnet\sdk` 下的各版本，区分 x86、x64 和 ARM64。 | `global.json` 和构建脚本锁定的版本。 |
| .NET 运行时 | 分开统计 .NET、Windows Desktop 和 ASP.NET Core 共享运行时。 | 应用要求的运行时类型、主版本和架构。 |
| CUDA / cuDNN | 统计标准安装位置下的 CUDA Toolkit 和 cuDNN 版本目录，排除显卡驱动。 | 机器学习框架和项目的版本要求。 |

只检查受支持的安装位置，自定义路径可能遗漏。每项显示该版本文件在 NTFS 上的实际分配量，分类和总量对跨版本共享的硬链接只计一次。横线表示占用未知，「部分」表示仅测得部分数据。合计只包含实测值，无法据此推断卸载能释放多少空间。

「另有较高版本」只比较同类型、同架构且找到安装目录的正式版。扫描不会判断旧版是否仍被项目使用。「定位卸载项」仅按记录 ID 筛选桌面软件，不会执行卸载。标记为 Visual Studio 管理的组件请在 Visual Studio Installer 中选择「修改」，核对工作负载和单个组件。

## 开发环境专项清理

在「空间回收 → 开发环境」点击「扫描开发缓存」，按工具查看文件预览，手动勾选后先做 Dry Run，再核对并确认。专项与常规清理各自保留勾选，重新扫描会清空专项选择。专项扫描只计算下表六条规则，首页和健康报告仍使用全量扫描结果。

| 规则 | 缓存 | 识别范围 |
| --- | --- | --- |
| `clean-071` | Rust Cargo | crates.io 注册表缓存的版本化 `.crate` 下载包 |
| `clean-085` | npm | `_cacache` 中已识别的内容和索引 |
| `clean-086` | pip HTTP | `http` 和 `http-v2` 的响应缓存 |
| `clean-095` | pnpm | npm 公共源的已识别元数据，支持旧布局及 v12 的 `.json` 和 v11 的 `metadata`、`metadata-full` 下的 `.jsonl` |
| `clean-096` | pip wheel | `wheels` 下符合缓存目录结构的 `.whl` 文件 |
| `clean-097` | Go | 编译缓存中的索引和编译结果 |

只处理至少 7 天未修改的普通文件，跳过多重硬链接、重解析点和无法可靠识别的项目目录。保留 `node_modules`、`_npx`、虚拟环境、工具链、源码和项目构建目录。清理会删除已确认的缓存文件，下次安装或编译可能需要联网或重新构建。请先结束安装和构建任务，需要离线工作的项目请保留依赖缓存。

程序从 Windows 默认位置及进程环境变量 `npm_config_cache`、`XDG_CACHE_HOME`、`CARGO_HOME`、`PIP_CACHE_DIR`、`GOCACHE` 定位缓存。无效的覆盖路径会跳过。仅在工具配置文件里指定的位置和未识别的缓存布局可能不会列出。

uv 缓存和 pnpm 共享仓库由各自工具管理。需要进一步处理时请参阅 [uv 缓存维护](https://docs.astral.sh/uv/concepts/cache/) 和 [pnpm store](https://pnpm.io/cli/store)。DismNext 不会执行这些命令。

从旧版升级的脚本请核对规则 ID。原来合并的 Cargo 和 Go、npm 和 pnpm、pip 和 uv 已按上表拆分。六条规则均为 L1，常规清理中的推荐和标准预设都不会自动选中。

## 按实际占用找出大文件和目录

v2.9.0 起，进入「空间分析」，勾选「同时测量 NTFS 实际占用」，选择本地目录或磁盘并开始分析。已经完成普通分析时，可点击「重新扫描并测量占用」。实测完成后，点击顶部的「逻辑大小」或「实际占用」即可切换整页排名，无需重新扫描。

- **逻辑大小**按路径累计文件长度。多个硬链接分开统计，稀疏文件的未分配区域也计入长度。
- **实际占用**统计可测得的 NTFS 普通文件数据流分配量。目录、扩展名和大文件分别从完整扫描结果排名。不同扩展名的硬链接按排序最靠前的已扫描路径归类，大文件榜只显示一次。文件系统元数据、备用数据流等不计入，数值不能用来预测回收收益。
- **共享硬链接**单列在所有链接所在的最近共同目录中。如果扫描范围内没有找齐全部链接，数据统一计入扫描根目录。子目录下另行标注的共享部分已由上级统计。例如两个目录各有一个指向同一份 6 MiB 数据的链接，实测时只计 6 MiB。共享汇总行仅供查看。
- **测量详情**可查看稀疏文件、压缩文件、脱机或占位项、重解析点以及无法测量的项目。扫描跳过带脱机或召回标记的项目和重解析点，不跟随目录链接。无法读取或未测得的项目会标明，详情最多列出 16 个样本。非 NTFS 或卷信息不可用时显示逻辑大小。

选中文件或目录后，底部会根据本机固定盘上的标准路径显示归属提示。可从这里预览相关清理规则，或进入 WindowsApps、开发组件管理核对版本。路径匹配不能证明文件可删，跳转不会勾选规则或发起卸载。回收确认和空间变化历史沿用逻辑大小。成功移入回收站后需重新测量，回收站内的文件仍占用空间。

## 对比清理前后的空间变化

1. 在桌面端「空间分析」中输入本地目录或盘符，点击「分析并记录」保存基准。普通分析、命令行扫描和 MCP 扫描都不会创建历史记录。
2. 清理后回到「空间变化」，选择原位置并点击「再次扫描并记录」。也可以直接在同一目录再次「分析并记录」。程序会按卷、目录和管理员权限分组，默认比较最近两次记录。
3. 查看目录增减、新上榜大文件或某个目录的历史趋势。存在相关清理规则时，可跳转查看当前预览，原有勾选保持不变。需要留档时可导出 Markdown 报告。

对比使用逻辑大小，父目录已包含子目录，不能逐行相加。增长和减少的目录各显示最多 300 项。新上榜大文件最多显示 300 项，包含先前未达到 100 MiB 的文件。只有 Windows 文件创建时间落在两次记录之间的项目才会标为「期间创建」。扫描跳过重解析点，权限或读取失败也可能让某个路径缺失。实际释放的空间请结合磁盘可用空间查看。

记录保存在应用数据目录的 `disk-history` 子目录中，通常是 `data\disk-history`，不可写时使用 `%LOCALAPPDATA%\DismNext\disk-history`。每组保留最近 10 次记录。记录包含目录和至少 100 MiB 的文件路径、大小等元数据，不包含文件内容。删除记录会保留原文件。分享报告或复制便携程序的数据目录前，请注意其中的本机路径。

## 命令行

下面的示例以源码构建出的 `dism-cli.exe` 为例。使用发布版时，把 `$cli` 换成下载后的路径即可。

```powershell
$cli = '.\target\release\dism-cli.exe'
& $cli info
& $cli scan
& $cli scan --developer
& $cli scan --apps
& $cli components
& $cli components --json
& $cli appx inventory
& $cli appx inventory --json
& $cli preview clean-100
& $cli clean clean-100
& $cli preview clean-085
& $cli clean clean-085
& $cli preview clean-042
& $cli clean clean-042
& $cli diskmap "$env:TEMP" --depth 2
& $cli diskmap "$env:TEMP" --depth 2 --allocated
& $cli opt list
& $cli snapshot list
```

`clean-042` 是内置的「临时文件」规则。`clean` 默认执行 Dry Run。运行 `clean clean-042 --execute` 会在终端展示本次复核结果，输入 `CLEAN` 后执行这份计划。用 `--help` 查看子命令。`info`、`scan` 和 `preview` 等命令支持 `--json`。

`scan --developer --json` 可单独列出六条开发缓存规则。MCP 工具 `dismnext_scan_cleanup` 可传入 `{"scope":"developer"}`，还可以加 `rule_id` 预览其中一条规则。省略范围时仍扫描全部规则。

`scan --apps --json` 返回包含 `rules`、`summary` 和 `inventory` 的对象。MCP 的 `dismnext_scan_cleanup` 传入 `{"scope":"apps"}` 时也会返回只读清单。指定 `rule_id` 只预览该范围内的一条规则。全量和开发缓存的 CLI JSON 保持原有数组格式。

`components --json` 返回只读开发组件清单。顶层 `allocated_bytes` 为去重后的合计，每项的 `allocated_bytes` 为单独统计的占用，`accounted_bytes` 为该项计入合计的字节数。未知值为 `null`。MCP 可调用 `dismnext_developer_components` 并传入 `{}`。桌面端通过 `POST /api/scans/start` 提交 `{"kind":"developer_components"}` 启动后台任务。

`appx inventory --json` 和只读 MCP 工具 `dismnext_windows_apps`（参数 `{}`）返回同一份结构。`groups` 按包家族组织各版本，`directory_listed`、`current_user_checked` 和 `all_users_checked` 分别说明目录枚举、当前用户注册和所有用户注册的核实情况。桌面端用 `POST /api/scans/start` 提交 `{"kind":"windows_apps"}`，可选的 `package_hints` 只接受包名数组。

`diskmap --allocated` 在 NTFS 上按实际占用输出排名。加上 `--json` 或通过 MCP 的 `dismnext_analyze_disk` 设置 `measure_allocation: true` 后，原始目录树、扩展名和大文件字段仍按逻辑大小排列。实测成功时另有 `allocated_view`，其中目录树和扩展名的 `size_bytes` 表示分配量，大文件保留逻辑长度并按 `allocated_bytes` 降序排列。

`startup toggle` 和 `features toggle` 都需要显式传入 `--enable` 或 `--disable`。

用 `snapshot preview <快照ID>` 只读查看差异和 `fingerprint`。用 `snapshot restore <快照ID> --fingerprint <预览指纹>` 执行同一份预览。对缺少优化后记录的快照，还需显式传入 `--allow-unverified`。该选项无法绕过已检测到的冲突。

用 `wim "D:\sources\install.wim" --json` 查看离线镜像的索引、版本和架构。Windows 允许时，报告也会列出系统 WIM 挂载记录。

## MCP 接入

实际清理时，先用 `dismnext_review_cleanup` 取得计划和预估影响，向用户展示并确认后，再用 `dismnext_confirm_cleanup` 提交该计划 ID。计划在当前 MCP 会话内有效，五分钟内可用一次。桌面端、CLI 和 MCP 共享清理互斥锁。

支持 stdio 的 MCP 客户端可以直接启动 `dism-cli.exe mcp`。以下示例使用 `mcpServers` 配置格式，请把 `command` 换成你机器上的绝对路径。

```json
{
  "mcpServers": {
    "dismnext": {
      "command": "C:/Tools/DismNext/dism-cli.exe",
      "args": ["mcp"]
    }
  }
}
```

客户端可获取系统概况、扫描规则、分析磁盘、查找重复文件和生成健康报告。清理工具 `dismnext_execute_cleanup` 默认使用 `dry_run: true`。

## 项目结构与验证

| 路径 | 职责 |
| --- | --- |
| [`crates/dism-core`](crates/dism-core) | Rust 核心引擎，负责规则解析、扫描、清理、快照和 Windows 系统操作。 |
| [`crates/dism-cli`](crates/dism-cli) | CLI 和 stdio MCP 服务。 |
| [`crates/dism-app`](crates/dism-app) | 本地 HTTP 服务、后台扫描任务和桌面启动器。 |
| [`ui`](ui) | 使用 React、TypeScript、Fluent UI 9 和 Vite 构建的中英双语界面。 |
| [`catalog/rules.json`](catalog/rules.json) | 构建时嵌入的清理与优化规则，请在此维护发布规则。旧 XML 导入工具只生成供人工审核的候选文件。 |

注册表快照保存在数据目录下的 `snapshots/`，自定义清理规则保存在 `custom_rules.json`。应用优先沿用工作目录或 EXE 所在目录下已有的可写 `data/`。新安装默认在 EXE 旁写入，便携位置不可写时使用 `%LOCALAPPDATA%\DismNext`。应用仍会查找旧位置中的已有数据。

完成前端和发布构建后，可在仓库根目录运行本地验证。

```powershell
npm --prefix ui run lint
npm --prefix ui test
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
.\scripts\check_portable_ui.ps1 -Executable .\target\release\dism-app.exe
```

[Windows CI](.github/workflows/windows-ci.yml) 在推送和 Pull Request 时检查代码风格、运行单元测试并校验内置规则库。打包检查会在临时目录运行桌面版和 CLI，验证内嵌界面的 gzip 响应、清理计划、MCP 握手和 v2.0.0 数据兼容性。推送到 `main` 后，检查通过的文件会保存在该次 CI 的 `dismnext-windows-x64` 产物中。

完成发布构建后，可在 Windows x64 上用 PowerShell 7 打包和检查。将示例路径中的版本号替换为当前构建版本。

```powershell
.\scripts\package_windows.ps1
.\scripts\check_windows_package.ps1 -PackageDirectory .\target\windows-release\v2.9.0
```
