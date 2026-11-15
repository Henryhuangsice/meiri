# 每日 · 体验版

用一张照片和一句话，记下每一天。

- **照片变成 3D 粒子**：浏览器里用 Depth Anything v2 估算景深，照片从土里“长”出来，再汇聚成画面。
- **照片信息**：读取拍摄时间、相机、镜头和参数，提取主色调，自动生成标签（时段、季节、色调），也可以自己加主体和标签。
- **盲盒**：把主页链接发给朋友，他们每次拆开一包、开出你的一条记录，一轮内不重复。
- **账号**：注册登录、改昵称、改密码、注销（记录和照片一起删除）。
- **社交**：喜欢、举报（多人举报后自动隐藏）。
- **隐私**：访客拿不到拍摄地点；可以设为“仅自己可见”；景深在本机计算。
- 支持 iPhone 的 HEIC 照片。

## 本地运行

需要 Node.js 22.13 以上（推荐 24）。

```bash
npm install
npm run dev
```

打开 http://localhost:5173 。数据存在 `data/`（SQLite 数据库 + 照片），不会提交到 Git。

第一次运行前建议先下载景深模型（约 73MB），否则网页会从 Hugging Face 加载，国内可能打不开：

```bash
npm run fetch-model
# 国内网络可以用镜像：
HF_ENDPOINT=https://hf-mirror.com npm run fetch-model
```

## 上线 / 体验链接

```bash
npm run build   # 会自动下载模型，然后打包到 dist/
npm start       # 默认端口 3000，可用 PORT 修改
```

或者用 Docker（任何支持 Docker 的平台都可以）：

```bash
docker build -t meiri .
docker run -p 3000:3000 -v meiri-data:/app/data -e MEIRI_INVITE_CODE=你的邀请码 meiri
```

**一定要给 `/app/data` 挂持久化磁盘**，否则重启后所有账号和照片都会丢失。

### 环境变量

见 [.env.example](.env.example)。常用的：

| 变量 | 作用 |
|---|---|
| `MEIRI_INVITE_CODE` | 设置后注册需要邀请码。分享链接可以带上：`https://你的地址/?invite=邀请码` |
| `MEIRI_TRUST_PROXY` | 部署在托管平台 / 反向代理后面时设为 `1`（Docker 镜像默认已设） |
| `MEIRI_DAILY_UPLOADS` / `MEIRI_MAX_ENTRIES` | 每人每天新建上限（默认 20）/ 总条数上限（默认 300） |
| `MEIRI_REPORT_HIDE` | 几个人举报后自动隐藏（默认 3） |
| `ANTHROPIC_API_KEY` | 填了才会出现“识别照片内容”，每次识别产生 API 费用 |

## 管理

在服务器上处理举报：

```bash
npm run admin -- reports         # 被举报的记录
npm run admin -- hide <记录id>
npm run admin -- unhide <记录id>  # 恢复并清空举报
npm run admin -- delete <记录id>
npm run admin -- users
```

## 文档

- [部署流程](docs/部署流程.md)：从临时试用链接到国内正式上线的步骤
- [技术文档](docs/技术文档.md)：技术选型、原因、安全设计和未来优化方向

## 测试

```bash
npm test
```

用临时数据目录启动接口，检查账号、记录、隐私、盲盒、喜欢、举报、限流、注销等 70 多项。

## 目录

```
index.html          页面结构
src/                前端：main.js（页面逻辑）、cloud.js（粒子渲染）、depth.js（景深）、
                    blindbox.js（盲盒）、photo.js（照片解码与信息）、tags.js（自动标签）
server/             后端：api.js（接口）、auth.js（账号）、db.js（数据库）、index.js（上线用的服务器）
scripts/            fetch-model.mjs（下载模型）、admin.mjs（管理命令）
test/               接口测试
```

## 体验版还没有的

找回密码（需要短信或邮件服务）、手机号登录、评论、关注、App 打包。
