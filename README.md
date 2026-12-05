# 图派 · AI 批量作图工作台

图派面向电商视觉批量作图。把多个需求文件夹导入工作台，自动对应原图、参考图和提示词中的图片编号，按任务提交 RunningHub。生成结果回存各自的需求文件夹，便于核对和交付。

[在线体验](https://tupai-image-workbench.vercel.app/) · [Windows 快速开始](#windows-快速开始) · [使用指南](docs/使用指南.md)

![图派 v1.9.0 在线演示，按需求文件夹分组的批量任务、模型设置和生成结果](docs/images/workbench-demo.png)

*图中使用在线示例的预设素材和模拟任务。体验无需配置 API Key。*

## 从需求到交付

| 环节 | 图派做什么 |
| --- | --- |
| 导入需求 | 选择或粘贴多个文件夹，读取 `作图需求.json`，按所属需求组织任务。 |
| 核对素材 | 将主图和参考图按实际发送顺序编号。例如文件夹里的「图片3」作为第二张输入时，发送提示词引用为 `@图片2`。 |
| 批量生图 | 按分类自动匹配模型，也能按任务调整模型、比例和清晰度。队列支持暂停、恢复查询与下载。 |
| 验收交付 | 结果回存到对应的 `AI/` 子目录。通过滑动对比原图与结果，标记可用性，并按需求查看出图可用率。 |

## Windows 快速开始

1. 准备 Windows 10 或 11、Microsoft Edge 和 Node.js 22 或更新版本。
2. 下载并解压 [当前源码 ZIP](https://github.com/liaoyiming222-art/tupai-image-workbench/archive/refs/heads/main.zip)，双击 `启动工作台.cmd`。
3. 首次可用「载入示例」检查导入和图片编号映射。需要真实生成时，在「API 设置」配置 RunningHub API Key，再导入自己的需求。

当前源码为 **v1.9.0**。[历史发布包](https://github.com/liaoyiming222-art/tupai-image-workbench/releases) 中的 Windows ZIP 为 v1.1.0。真实生图所用素材会在执行时上传至 RunningHub，结果和执行记录保存在本机。

## 项目资料

- [使用指南](docs/使用指南.md) · [需求 JSON 模板](docs/作图需求.example.json) · [可导入的样例目录](示例需求/)
- [实现说明](docs/设计方案.md) · [开发与验证](CONTRIBUTING.md) · [版本记录](CHANGELOG.md)
- [作品集展示素材](docs/portfolio-assets/README.md) · [权利声明](LICENSE)
