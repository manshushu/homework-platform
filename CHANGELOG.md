# 更新日志 (Changelog)

本项目为中小学课堂作业收发平台，以下记录各版本的主要功能与改动。

## [v1.8.0] - 2026-12-18

### 课堂学习单全链路拆分与运维收尾
- **课堂后端路由拆分**：将 `server/routes/classroom.js` 拆分为 `server/routes/classroom/` 下的 `helpers.js`、`studentFlow.js`、`templates.js`、`batches.js` 4 个高内聚子模块，原入口精简为薄聚合路由。
- **教师端课堂看板拆分**：将 `public/js/teacher-classroom.js` 中的学生答题抽屉/复盘浮层拆出为 `public/js/teacher-classroom-detail.js`，将课程选择弹窗与历史批次列表拆出为 `public/js/teacher-classroom-picker.js`。
- **学生端学习单拆分**：将 `public/js/worksheet.js` 中的复盘与教师演示模式拆出为 `public/js/worksheet-replay.js`，同步更新 `public/worksheet.html` 加载顺序。
- **运维脚本与测试去耦合**：收紧 `scripts/upgrade_deploy.ps1` 的进程清理范围至目标目录，将 `verify_classroom_v2.js` 与 `verify_l16_v04_import.js` 改为动态空闲端口，移除 `verify_classroom_flow.js` 中的硬编码桌面路径。

## [v1.7.0] - 2026-12-18

### 模块化拆分
- **后端主路由拆分**：将 `server/routes/api.js` 拆分为 `server/routes/api/` 下的 6 个高内聚子模块（`helpers.js`、`authAndClasses.js`、`broadcastAndStats.js`、`materials.js`、`checkSettingsAndPresets.js`、`submissions.js`），原入口精简为薄聚合路由。
- **教师端前端脚本拆分**：将 `public/js/teacher.js` 中的资料管理、班级与名册、提交汇总与 ZIP 导出、批改与 AI 渠道设置、Mind+/Word 预览渲染拆出为独立的 `public/js/teacher-*.js` 模块（全部受 `/js/teacher*.js` 统一鉴权保护），并同步更新 `public/teacher.html` 加载顺序。
- **测试端口动态化**：将 `tests/verify_classroom_flow.js` 的固定端口改为动态分配空闲端口，消除与本机其他服务的端口冲突。

## [v1.6.0] - 2026-12-18

### 架构解耦与安全加固
- **安全与运维防线加固**：
  - `server/utils/auth.js` 与 `server/routes/api.js` 新增按客户端 IP 的教师登录防爆破限流（10 分钟内失败 5 次锁定 5 分钟并返回 `429`）。
  - `server/index.js` 将全局 JSON/表单请求体上限收紧至 `10mb` 并正确透传 `413` 状态码；`server/utils/antiCopy.js` 为 `materialHashCache` 增加容量上限防止常驻内存增长。
  - `scripts/build_update_pack.ps1` 排除 `roster.json`、`*.bak*` 与 `_backup_*`；`scripts/run_service.ps1` 收紧孤儿进程清理条件至当前项目路径。
- **课例内容与平台源码主干解耦**：
  - 移除源码主干中的 `server/data/worksheets/` 与 `server/pilot/`，改为通过 `storage/worksheet_seeds/` 与 `server/utils/pilotAssets.js`（默认 `storage/references/pilot/`）加载。
  - 更新 `tests/verify_classroom_flow.js` 与 `tests/verify_classroom_v2.js` 使用自包含临时测试夹具。
- **核心批改模块拆解**：将 `server/utils/homeworkChecker.js` 拆分为 `server/utils/grading/` 下的 `fileExtractor.js`、`aiPool.js`、`presetMatcher.js`、`uploadGuard.js`、`classroomGrader.js` 5 个高内聚子模块。
- **一键安全发布脚本**：新增 `scripts/deploy_home_win.ps1`，固化工作区洁净检查、`npm test` 门禁、纯跟踪文件打包、远端备份、模块自检与 `/api/info` 验收流程。

## [v1.5.0] - 2026-12-18

### 新增与优化
- **在线课堂学习单与互动网页嵌入**：支持 Word 学习单解析、HTML 互动网页零改动嵌入（`/classroom-apps`）、课堂批次控制、SSE 实时进度同步、阶段达成度统计与教师复核。
- **防抄袭检测、证据链批改与多渠道 AI 轮询**：支持同设备/同哈希防抄袭记录（不误扣宠物积分）、基于课程依据的证据链自动批改、结构化 Word 学习单识别，以及多渠道 AI Key 自动轮询与故障切换。
- **任务附件与权限隔离模块**：新增 `server/routes/assignments.js` 与教师/学生任务管理界面，支持附件可见范围控制、临时访问口令与 Range 下载。
- **工程化与安全加固**：
  - 统一 `server/index.js` 对 `/js/teacher*.js` 的教师端鉴权拦截，补齐 `teacher-assignments.js` 的访问保护。
  - 将 `homework_assignments` 与 `homework_assignment_files` 建表语句统一收口至 `server/db.js`，并重构 `server/routes/assignments.js` 提升可读性。
  - 新增 `npm test`（`scripts/run_tests.js`）一键回归测试入口，规范依赖外部素材的测试在缺素材时输出 `SKIP`；清理历史备份文件与已合并旧分支。

## [v1.4.0] - 2026-11-22

### 新增与优化
- **按天/按周/自定义时间筛选**：新增日期范围解析工具，支持按今天、本周、指定周次、指定日期、自定义起止时间段或全部历史筛选作业记录与班级统计。
- **广播与学生状态时间范围联动**：教师开启未交学号广播及学生查询个人提交状态时，按选定时间范围计算已交与未交名单。
- **学生提交汇总与 Excel 导出**：新增教师端学生提交汇总视图及 `/api/teacher/student-summary`、`/api/teacher/student-summary/export` 接口，支持导出独立 `.xlsx` 汇总表，ZIP 导出包内同步附带对应时间范围的汇总 Excel。
- **批量清理与历史统计导入**：新增 `/api/submissions/batch-delete` 批量清理指定范围提交记录并同步删除磁盘文件；新增 `historical_submissions` 数据表及 `scripts/import_history_stats.js` 历史统计导入脚本。
- **文件名规范与扩展集成**：提交文件自动附带时间戳并剥离重复前缀，新增桌面宠物提醒联动（`notifyPetServer`），完善后台服务与一键升级部署脚本。
- **自动化测试**：新增按天/按周筛选与批量清理测试 `tests/verify_time_filter.js`（20 项检查），同步更新多文件与命名测试 `tests/verify_multi_and_naming.js`（16 项检查）。

## [v1.3.0] - 2026-11-13

### 新增与优化
- **一键打包升级与部署**：新增 `打包升级包.bat`、`scripts/build_update_pack.ps1`、`scripts/upgrade.manifest`、`一键升级部署.bat`、`一键升级部署.exe` 及 `scripts/upgrade_deploy.ps1`，支持快速打包更新并部署到机房服务器。

## [v1.2.1] - 2026-11-13

### 优化
- **学生端窄屏与半屏适配**：调整学生端页面布局与间距，在半屏或窄窗口下优先突出作业提交卡片。

## [v1.2.0] - 2026-11-13

### 新增与优化
- **教师端 SSE 实时同步**：教师端接入 Server-Sent Events（SSE），学生提交作业后可秒级收到更新推送，无需手动刷新。
- **精简学生端界面与全窗拖拽区**：精简学生端界面元素，支持全窗口拖拽上传文件。

## [v1.1.0] - 2026-11-13

### 新增与优化
- **多文件拖拽上传**：支持学生端一次性拖拽或选择多个文件上传，教师端同步支持一次发布多个学习资料。
- **规范化文件命名与重交保留**：自动整理提交文件名（`学号_姓名_原文件名`），多次提交同名文件自动保留不覆盖。
- **自动化测试**：新增 `tests/verify_multi_and_naming.js` 验证多文件上传与命名规范。

## [v1.0.0] - 2026-11-13

### 初始版本
- **课堂作业收发基础平台**：基于 Node.js + Express + SQLite 构建，提供学生端免登录交作业与资料下载、教师端认证登录、班级与名册导入管理、未交学号广播、ZIP 打包导出、Windows 后台服务启停与本地局域网访问入口。
