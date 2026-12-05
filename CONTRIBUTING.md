# 参与开发

维护者：liaoyiming222-art。当前项目保留所有权利，代码再利用请先联系维护者。

## 本地运行

使用 Windows 10/11 和 Node.js 22 或更新版本。本项目没有第三方 npm 依赖。

```bash
npm start
npm test
```

测试使用模拟 RunningHub 服务；不要将真实 API Key、客户素材或生成结果加入测试。

## 提交更改

1. 创建独立分支，说明问题和预期行为。
2. 保持既有六字段需求格式兼容；调整协议时同步更新使用指南、模板和 Schema。
3. 修改模型调用时，以官方文档为依据；空比例不得补默认业务比例。
4. 修改图片序列时，验证原图编号到模型输入顺序的转换。
5. 运行测试，检查提交列表不含 `.local/`、个人路径截图、API Key、业务图片和 AI 输出。
6. 在 Pull Request 中说明改动与验证方式。

修改共用页面、模型目录或编号映射后运行 `npm run build:demo`，同步生成 demo/public，再运行 `npm run check:demo`。在线演示不得引入真实模型调用、个人素材或真实 Key 输入。Windows 原生组件相关测试按文件串行执行。

问题反馈请包含操作步骤、预期和实际结果；截图、日志须去除 Key、客户素材和个人信息。

## 仓库目录

```text
lib/         需求解析、编号映射、模型调用、凭据与目录组件
native/      Windows 原生组件源码
public/      工作台页面、图标和结果预览
scripts/     启动器、测试素材和演示构建
tests/       自动化测试
docs/        使用指南、需求模板、设计说明和展示素材
demo/        独立静态演示版本（生成文件与模拟数据层）
示例需求/     可直接导入的示例
```

## 验证演示

- `npm run preview:demo` 在本机预览，`npm run check:demo` 校验生成文件。
- GitHub Actions 在 Windows 上验证 Node.js 22 和 24，并编译 Windows 启动器。
- 在线版以 `demo` 为 Vercel 项目根目录，直接部署 `demo/public`。

## 记录需求整理事件

外部整理流程可向本机 `POST /api/preparation-event` 提交 `{kind:"folder",folder}` 或 `{kind:"image",folder,file}`。将本机 `/api/state` 返回的 `token` 置于 `X-Local-Token` 请求头。路径使用绝对路径，目录须已有 `作图需求.json`，图片位于对应的 `原图/`。导入也会自动登记需求文件夹及其中的原图。同一路径只计一次，新增图片可在下次导入时补记。

## API 依据

- [Nano Banana 2](https://www.runninghub.ai/zh-cn/call-api/api-detail/2027196343409463297)
- [GPT Image 2.0](https://www.runninghub.ai/zh-cn/call-api/api-detail/2046503667076751361)

使用 Bearer 认证，先上传素材，再提交指定模型接口，并通过 `/openapi/v2/query` 查询结果。模型目录和参数限制位于 `lib/catalog.mjs`；RunningHub 的权限、计费及可用性由平台决定。
