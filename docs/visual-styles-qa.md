# Ulixes 1.6.8 VisualStyles 试装记录

本版以研究分支的 ThemeGuide（645fd5a）为基准。发布用样式表的 `!important` 从 857 处降到 689 处，减少 168 处（19.6%）。这些声明保留原属性、值和顺序，仅降低了优先级。未增加选择器权重。没有测量速度提升或社区评分。

## 从 Cupertino 借鉴的做法

核对了 [Cupertino 4.1.2](https://github.com/svnaxis/obsidian-cupertino/blob/263d8f7cc9fac1e47b6d6e07261f9669c612eb0b/manifest.json) 的 [SCSS 入口](https://github.com/svnaxis/obsidian-cupertino/blob/263d8f7cc9fac1e47b6d6e07261f9669c612eb0b/src/theme.scss)、[基础变量](https://github.com/svnaxis/obsidian-cupertino/blob/263d8f7cc9fac1e47b6d6e07261f9669c612eb0b/src/app/root.scss)和[生成的样式表](https://github.com/svnaxis/obsidian-cupertino/blob/263d8f7cc9fac1e47b6d6e07261f9669c612eb0b/theme.css)。它分开组织外观变量、编辑器、控件、布局和可选功能。去掉注释后，生成文件中有 170 处高优先级标记。两个产品覆盖的界面不同，不能用总数比较质量。

Ulixes 采用同样的组织思路，保留自己的颜色、字体、尺寸和交互，未引入 Cupertino 的代码、资源或 Sass 依赖。用户仍然只安装一个插件。

## 修改视觉规则

- 在 [styles](../styles/) 目录编辑对应模块。37 个 CSS 文件的加载顺序由 [build-styles.mjs](../scripts/build-styles.mjs) 指定。历史覆盖规则保持在原来的位置。增加文件时也要在列表中登记。
- [writing-appearance.ts](../src/themes/writing-appearance.ts) 把编辑器设置映射成当前窗口的类名和 CSS 变量，并为预览和正文提供相同的字重、斜体与装饰线判断。窗口生命周期、持久化和交互仍归插件负责。两处启动遮罩在构建时同步嵌入，首次绘制不等待额外请求。
- 根目录的 `styles.css` 是生成文件。运行 `npm run styles` 可单独重建。测试、正式构建和开发监听也会自动生成。修改生成文件会在下次构建时丢失。安装包仍只含 main.js、manifest.json 和 styles.css。
- [本轮编号](visual-priorities.json) 按 645fd5a 的样式表从 1 计。[剩余登记表](priority-inventory.json) 用于防止新增未经审查的优先级覆盖。完整本地研究历史可运行 `npm run styles`、`node scripts/verify-gesture721.mjs`、`node scripts/check-style-priorities.mjs` 和 `node scripts/desktop-cascade.mjs` 复核。

## 验证范围

- 两次构建逐字节一致，其中一次从不含生成文件的干净源码开始。178 个文件共 2,087 项测试通过。静态检查剩一条已有的 keyCode 弃用警告，用于防止输入法选词时误提交。
- 全部选择器分组的最终声明顺序一致。7,182 个桌面记录中，124 个仅变更优先级。原有 183 个层叠冲突的胜出声明与落败位置一致。33 个落败声明降级后更新了含优先级的标识，去掉了旧清单中 9 个失效条目。
- 在默认主题明暗模式下，对照独立 Mac Obsidian 样例库 54 个界面，无样式或状态差异。顶栏 116 对截图、672 组状态、728 个过渡采样均无差异。另对照 576 组窗口主题设置与 36 组预览状态。
- WebKit 组件样本 20,803 组通过。离线 Chromium 和 WebKit 对照覆盖桌面与模拟手机。手机设置另测 140 组主题行、784 组选择框和 420 次点击。未使用 iPhone 真机，也未验证全部第三方主题。
- 尝试扩大降级范围时，发现脱离常规容器的弹窗可能在锁定时仍显示。已保留遮罩优先级并增加回归测试。抽屉、滑动和启动时的部分规则也按原状保留。剩余 689 处包括证据不充分的规则，不能推断每处都必须保留。
- 从 1.6.7 和八个 1.6.8 试装包出发，在隔离的临时库里验证安装、重复安装、损坏包和错误库拒绝、回退、设置及文稿保留。校验了 ZIP 清单和摘要。三个插件文件扫描本机路径、已知私人文稿片段、邮箱及常见密钥模式均无匹配。未安装到个人库。
