# 课堂作业收发平台 (`homework-platform`)

面向机房离线局域网的作业收发与课堂互动平台，基于 Node.js + Express 5 + `multer` + `adm-zip` + `xlsx` + SQLite（`storage/homework_platform.db`），集成作业收发、在线学习单（`/worksheet`）、互动网页嵌入（`/classroom-apps`）、防抄袭检测、自动批改及电子宠物积分联动。

## 核心目录与文件
- `server/index.js`：服务入口，默认监听 `3000`（支持 `PORT`），负责教师端鉴权保护（`/teacher` 与 `/js/teacher*.js`）、`/classroom-apps` HTML 适配器注入及路由挂载。
- `server/db.js`、`server/classroomDb.js`：主库与课堂学习单数据层；运行时数据在 `storage/`（`homework_platform.db`、`materials/`、`submissions/`、`worksheets/`、`references/`），`storage_exp/` 为实验库。
- `server/routes/`：`api.js`（薄聚合入口）及 `api/`（`helpers.js`、`authAndClasses.js`、`broadcastAndStats.js`、`materials.js`、`checkSettingsAndPresets.js`、`submissions.js`）、`classroom.js`（薄聚合入口）及 `classroom/`（`helpers.js`、`studentFlow.js`、`templates.js`、`batches.js`）与 `assignments.js`（任务与附件分发）。
- `server/utils/`：`homeworkChecker.js`、`grading/`（`fileExtractor.js`、`aiPool.js`、`presetMatcher.js`、`uploadGuard.js`、`classroomGrader.js`）、`pilotAssets.js`、`antiCopy.js`、`petSync.js`（对接电子宠物 `3001` 端口）、`docxWorksheetParser.js`、`htmlEmbedInjector.js`、`classroomAggregator.js`、`stageAttainment.js`、`stageReviewStore.js`、`auth.js`、`classroomAuth.js`、`sseHub.js`、`summaryExcel.js`。
- `public/`：`index.html`（学生端）、`teacher.html` / `teacher-login.html`（教师端）、`worksheet.html`（学习单，含 `worksheet-replay.js`、`worksheet.js`），以及 `js/`（教师端拆分为 `teacher.js`、`teacher-materials.js`、`teacher-classes.js`、`teacher-summary-export.js`、`teacher-check-settings.js`、`teacher-preview-renderers.js`、`teacher-designer.js`、`teacher-classroom-detail.js`、`teacher-classroom-picker.js`、`teacher-classroom.js`、`teacher-assignments.js`）、`css/`、`vendor/`。
- `scripts/`：启动、服务管理、升级部署、打包、数据导入及测试脚本（`deploy_home_win.ps1`、`run_tests.js`、`build_update_pack.ps1`、`upgrade_deploy.ps1`、`manage_service.ps1`、`Launcher.cs`、`UpgradeLauncher.cs`）。
- `tests/`：独立自动化验证脚本 `verify_*.js`。

## 常用命令
- 启动服务：`npm start`（或 `node server/index.js`）。
- 本地访问：学生端 `http://localhost:3000`，教师端 `http://localhost:3000/teacher`。
- 全量回归：`npm test`（顺序运行所有 `tests/verify_*.js`，缺外部素材时自动 `SKIP`）。
- 单项验证：直接执行 `node tests/verify_<模块>.js`。
- 一键发布到 `home-win`：`powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy_home_win.ps1`（支持 `-DryRun`、`-SyncPilotAssets`）。

## 关键约束与避坑
- **保护真实数据**：严禁修改或清空 `storage/` 下的真实数据库与学生提交文件；调试实验优先使用 `tests/` 脚本或 `storage_exp/`。
- **机房完全离线**：前端第三方库统一放 `public/vendor/`，禁止引用外网 CDN。
- **检索必须避开冗余目录**：搜索或扫描时跳过 `dist_update/`（含多份历史升级包副本）、`public/_backup_*` 和 `public/vendor/`（含兆级打包库），避免污染结果和浪费 token。
- **大文件局部读取**：`public/js/teacher.js`（约 70KB）、`public/js/teacher-classroom.js`（约 51KB）、`public/js/worksheet.js`（约 47KB）体积较大，改动前先按关键词定位再局部读取。
- **Windows 部署脚本规范**：改动 `.bat` 须保持纯 ASCII、CRLF 换行且首行 `cd /d "%~dp0"`；`.ps1` 须为 UTF-8 with BOM + CRLF。
- **教师端脚本必须受鉴权保护**：新增或拆分的教师端前端脚本不得裸露在 `public/` 默认静态托管路径下，必须放入受鉴权保护的目录或在 `server/index.js` 的 `express.static` 之前统一挂载教师鉴权拦截路由。
- **建表语句只能放在 db 层**：所有 `CREATE TABLE` 及表结构迁移逻辑统一写在 `server/db.js` 或 `server/classroomDb.js`，禁止散落到 `server/routes/` 或 `server/utils/` 中。
- **课例内容不放进源码主干**：具体课例素材、学习单模板、示范作品等教学内容数据不放进源码主干目录（如 `server/`、`public/`），运行时通过 `storage/` 存放或界面导入，与系统代码解耦。

## 远程发布到 home-win
- **发布规则**：代码修改并在本地通过对应 `tests/verify_*.js` 自动化验证后，直接推送到 `home-win` 更新生产环境（SSH 别名 `home-win`，生产目录 `D:\作业收发平台`，计划任务 `HomeworkPlatformServer`，服务端口 `3000`）。
- **标准安全流程**：
  1. 传输使用纯 ASCII 临时压缩包（如 `C:\Temp\hw_deploy_*.zip`），再在远端用 PowerShell `-EncodedCommand` 解压覆盖，避免 `scp` 中文路径编码问题。
  2. 停服只停 `HomeworkPlatformServer` 计划任务、`run_service.ps1` 与 `server\index.js` 对应进程，严禁误杀同机 `3001` 端口的 `XiwoPetServer`（`src\server.js`）。
  3. 覆盖前先备份 `D:\作业收发平台\storage\homework_platform.db*` 至 `storage\backups\upgrade_<时间戳>`，并将本次变更涉及的旧程序文件备份至 `_deploy_backups\deploy_<时间戳>`；严禁覆盖或清空 `storage/` 与 `node_modules/`。
  4. 覆盖后在远端执行 `node -c` 语法校验与模块加载自检，再启动 `HomeworkPlatformServer`。
  5. 验收：远端 `http://127.0.0.1:3000/api/info` 返回 `200`，`HomeworkPlatformServer` 与 `XiwoPetServer` 均处于 `Running`，并清理远端临时压缩包。

## 协作与变更规范（每次开工前先读）
- **仓库是唯一来源**：线上 home-win 只从本仓库发布，不手工往线上放文件，也不在线上直接改代码。线上出现仓库没有的文件，先拉回、提交，再继续做事。
- **开工前**：先运行 `git status`，工作区不干净就先说明并处理，不在脏状态上叠加新改动。
- **小步提交**：一个功能或一个修复一次提交，提交说明写清做了什么。同一次任务里不要攒到几十个文件才提交，收工前工作区必须干净。
- **发布前**：对应的 `tests/verify_*.js` 通过，`git status` 干净，且已提交。发布后向用户汇报提交哈希，并确认 `/api/info` 返回 200。
- **不改测试迁就代码**：测试与代码冲突时，先判断是代码有问题还是需求变了。凡是会改变作业判定结果的规则（例如判合格、转教师复核），先问用户，不自行决定，改完在提交说明里写明。
- **版本与文档**：发版时同步更新 `CHANGELOG.md` 和 `package.json` 版本号（平时按功能或修复小步提交即可），新增或删除模块时更新本文件的“核心目录与文件”。
- **本地与线上差异**：预览模式（`HOMEWORK_PREVIEW=1`）等只在本地生效的改动，必须在提交说明或本文件里写明，不要悄悄形成差异。
- **依赖本机素材的测试**：缺素材时输出 SKIP，不报错退出。
- **大文件**：`teacher.js`、`homeworkChecker.js`、`teacher-classroom.js` 已很大。新增功能优先放新模块，不继续往里堆；只在被迫修改这些文件时顺手拆出受影响的部分。
- **不入库**：学生名单、数据库、提交文件、备份目录、`scratch/`。
- **收工汇报**：说明改了什么、跑了哪些测试、哪些没跑、是否已发布、工作区是否干净。