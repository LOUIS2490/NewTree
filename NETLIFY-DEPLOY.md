# NewTree 独立 Netlify 网站

当前正式项目为 **newtree1**，网址为 [https://newtree1.netlify.app](https://newtree1.netlify.app)。所有者已建立管理员并开放公司登录入口，反馈收货、照片、跨设备同步、司机任务和计时正常。生产只读检查确认登录保护仍有效、密码最低为 4 个字符；备份恢复的生产反馈仍待确认。旧资料没有自动迁移，真实 ERP 箱标对接仍未接入。日常操作见 [DAILY-USE.md](DAILY-USE.md)。

以下为维护及以后新建项目的配置说明。日常员工登录不需要 ChatGPT 或 Netlify 账号。

## 新建项目

1. 登录 [Netlify](https://app.netlify.com/)，选择 **Add new project → Import an existing project → GitHub**。
2. 允许 Netlify 访问 `LOUIS2490/NewTree`，选择该仓库。使用已经包含本版变更的分支；合并后选择 `main`。
3. 项目名可填 `NewTree`；Netlify 会检查网址名称是否可用，不会覆盖原参考网站。
4. 构建命令为 `npm run build:netlify`，发布目录为 `dist/netlify-public`，Node 版本为 `24`。仓库里的 `netlify.toml` 已提供这些设置。
5. 在项目环境变量中添加 **`NEWTREE_SETUP_KEY`**，Scopes 选择包含 **Functions** 的范围，Production 保存 32–200 个字符的随机密钥。仅创建变量名、列表显示 `0 values in 0 deploy contexts` 时尚未配置成功；应确认 Production 实际有值，保存后重新部署并等待新的 **Published**。被取消的部署不会替换原成功版本。不要把密钥提交到 GitHub；它是首次初始化凭据，不是员工密码。
6. 首次部署成功后，检查项目的 **Database** 和 **Server** 页面。数据库按 `netlify/database/migrations` 中的 SQL 自动建立，附件保存在该项目的 Netlify Blobs 中。若数据库未建立，可到 **Data & Storage → Database** 创建后重新部署。

依照 Netlify 当前文档，Database 及 Server 需要支持 credits 的套餐；Server 当前处于 Early Access，适合低流量生产使用。数据库计算、网站请求和附件流量会消耗相应额度。启用前应检查你的实际套餐与额度，不承诺全部免费。没有在你的账号中开通付费项目或更改套餐。

## 首次管理员和员工

打开新项目分配的 HTTPS 网址，输入初始化密钥，再填写管理员姓名、登录账号和密码。账号为 3–40 位英文字母、数字、点、下划线或短横线；密码至少 4 个字符。

初始化完成后，密钥不能再次建立管理员。可从 Netlify 环境变量中移除该密钥并重新部署，已建立的公司账号继续有效。之后通过 **员工管理** 添加员工、编辑岗位、停用账号和重置密码。员工只需要网站网址和公司账号。

不要为员工开启 Netlify 的团队登录保护或站点密码保护；公司账号权限已经由业务接口检查，额外的平台登录保护会在到达公司登录页前拦住员工。

## 旧资料迁移与切换

原网站继续保留，不会自动删除、覆盖或转移资料。新项目数据库一开始为空。

- 普通业务资料：在旧网站由管理员下载完整 `.ntbackup`，到新网站 **备份与恢复** 选择文件、核对预览后恢复。原始照片、文档、单据 ID、日期与历史任务时间包含在业务备份中。
- 员工账号：业务备份不包含账号密码或员工配置。不要把创建同名账号当成保留同一个员工 ID；旧收货归属与送货任务引用的是 ID。
- 有未完成任务或需要保留员工本人编辑权限时：先安排员工 ID 的迁移或明确映射，再恢复；进行中的任务若无法关联到有效司机，系统会拒绝整份恢复。不要通过删掉任务、改编号或关闭权限检查强行导入。
- 切换前停止旧站写入，下载最后一份备份，核对新站记录数量、金额、附件、账号权限与未完成任务，再把新网址发给员工。新旧网站不会自动互相同步。

若旧站尚未建立管理员、无法导出备份，先处理旧站所有者初始化或专门导出，不假定新的空站已包含旧资料。

## 构建与验证

```powershell
npm ci
npm test
npm run build:netlify
```

`netlify/server/index.mjs` 处理 `/api/*`，`PostgresStore` 用事务和数据库锁保留原有并发更新、账号撤销和最后一个管理员保护。Netlify 入口强制公司账号模式，丢弃访客伪造的平台身份与 IP 头。

记录保存到 Netlify Database，附件保存到项目级 Blobs，重新部署不会清空。部署预览使用独立数据库分支和独立附件写入区；已继承附件只读回源，预览中的删除和清理不能删除生产附件。单附件上限仍为 10 MB，业务记录信息上限仍为 6 MB；备份容量与原版一致。

本地 Netlify 检查使用真实 PostgreSQL 引擎（PGlite）、内存 Blobs 替身和真实 Chromium。覆盖独立初始化、员工权限、附件原字节、备份恢复、并发与回滚、司机任务、整批扫码与错店拦截。未操作生产员工或业务单据；上线后仍需检查实际 Netlify 数据库、附件服务与手机扫码。

实际 ERP 标签编号解析仍按原约定留到后续。

## 官方参考

- [Netlify Server](https://docs.netlify.com/build/server/)
- [Database 设置](https://docs.netlify.com/build/data-and-storage/netlify-database/getting-started/)
- [数据库事务 API](https://docs.netlify.com/build/data-and-storage/netlify-database/api/)
- [Netlify Blobs](https://docs.netlify.com/build/data-and-storage/netlify-blobs/)
