# 课堂作业收发平台 (`homework-platform` v1.4.0)

面向机房离线局域网的作业收发与课堂互动平台，基于 Node.js + Express 5 + `multer` + `adm-zip` + `xlsx` + SQLite（`storage/homework_platform.db`），集成作业收发、在线学习单（`/worksheet`）、互动网页嵌入（`/classroom-apps`）、防抄袭检测、自动批改及电子宠物积分联动。

## 核心目录与文件
- `server/index.js`：服务入口，默认监听 `3000`（支持 `PORT`），负责教师端鉴权保护（`/teacher` 与 `/js/teacher*.js`）、`/classroom-apps` HTML 适配器注入及路由挂载。
- `server/db.js`、`server/classroomDb.js`：主库与课堂学习单数据层；运行时数据在 `storage/`（`homework_platform.db`、`materials/`、`submissions/`、`worksheets/`、`references/`），`storage_exp/` 为实验库。
- `server/routes/`：`api.js`（作业、资料、统计、批改）与 `classroom.js`（课堂互动、学习单、SSE）。
- `server/utils/`：`homeworkChecker.js`、`antiCopy.js`、`petSync.js`（对接电子宠物 `3001` 端口）、`docxWorksheetParser.js`、`htmlEmbedInjector.js`、`classroomAggregator.js`、`stageAttainment.js`、`stageReviewStore.js`、`auth.js`、`classroomAuth.js`、`sseHub.js`、`summaryExcel.js`。
- `public/`：`index.html`（学生端）、`teacher.html` / `teacher-login.html`（教师端）、`worksheet.html`（学习单），以及 `js/`、`css/`、`vendor/`。
- `scripts/`：启动、服务管理、升级部署、打包及数据导入脚本（`build_update_pack.ps1`、`upgrade_deploy.ps1`、`manage_service.ps1`、`Launcher.cs`、`UpgradeLauncher.cs`）。
- `tests/`：独立自动化验证脚本 `verify_*.js`。

## 常用命令
- 启动服务：`npm start`（或 `node server/index.js`）。
- 本地访问：学生端 `http://localhost:3000`，教师端 `http://localhost:3000/teacher`。
- 单项验证：直接执行 `node tests/verify_<模块>.js`。

## 关键约束与避坑
- **保护真实数据**：严禁修改或清空 `storage/` 下的真实数据库与学生提交文件；调试实验优先使用 `tests/` 脚本或 `storage_exp/`。
- **机房完全离线**：前端第三方库统一放 `public/vendor/`，禁止引用外网 CDN。
- **检索必须避开冗余目录**：搜索或扫描时跳过 `dist_update/`（含多份历史升级包副本）、`public/_backup_*` 和 `public/vendor/`（含兆级打包库），避免污染结果和浪费 token。
- **大文件局部读取**：`public/js/teacher.js`（约 156KB）、`public/js/teacher-classroom.js`（约 81KB）、`server/utils/homeworkChecker.js`（约 78KB）、`server/routes/api.js`（约 66KB）体积很大，改动前先按关键词定位再局部读取。
- **Windows 部署脚本规范**：改动 `.bat` 须保持纯 ASCII、CRLF 换行且首行 `cd /d "%~dp0"`；`.ps1` 须为 UTF-8 with BOM + CRLF。

## 远程发布到 home-win
- **发布规则**：代码修改并在本地通过对应 `tests/verify_*.js` 自动化验证后，直接推送到 `home-win` 更新生产环境（SSH 别名 `home-win`，生产目录 `D:\作业收发平台`，计划任务 `HomeworkPlatformServer`，服务端口 `3000`）。
- **标准安全流程**：
  1. 传输使用纯 ASCII 临时压缩包（如 `C:\Temp\hw_deploy_*.zip`），再在远端用 PowerShell `-EncodedCommand` 解压覆盖，避免 `scp` 中文路径编码问题。
  2. 停服只停 `HomeworkPlatformServer` 计划任务、`run_service.ps1` 与 `server\index.js` 对应进程，严禁误杀同机 `3001` 端口的 `XiwoPetServer`（`src\server.js`）。
  3. 覆盖前先备份 `D:\作业收发平台\storage\homework_platform.db*` 至 `storage\backups\upgrade_<时间戳>`，并将本次变更涉及的旧程序文件备份至 `_deploy_backups\deploy_<时间戳>`；严禁覆盖或清空 `storage/` 与 `node_modules/`。
  4. 覆盖后在远端执行 `node -c` 语法校验与模块加载自检，再启动 `HomeworkPlatformServer`。
  5. 验收：远端 `http://127.0.0.1:3000/api/info` 返回 `200`，`HomeworkPlatformServer` 与 `XiwoPetServer` 均处于 `Running`，并清理远端临时压缩包。
