# 超星慕课自动连播助手 v1.0（Edge 扩展）

一个简洁、轻量的 Microsoft Edge（Manifest V3）浏览器扩展，用于在超星 / 学习通（`chaoxing.com`、`xueyinonline.com` 及高校学习页）观看慕课视频时，**当前视频播放结束后自动切换到下一个视频或下一小节并继续播放**。

## 主要功能

- **多层级自动衔接**：支持同页多个视频依次切换、同节多标签页切换、点击“下一节”按钮，以及左侧目录树跳转。
- **切换前倒计时与取消**：播放结束后提供可配置的倒计时（`0–15` 秒），倒计时期间可随时点击「立即切换」或「取消」。
- **进入视频页自动起播**：进入任意有视频的学习页面后自动开始播放第一个未完成视频（多视频页不会同时出声），并能区分脚本/页面初始化暂停与你的手动暂停（仅在你实际操作暂停或稳定播放后尊重手动暂停）。
- **清晰的状态浮窗**：学习页右下角显示当前版本号（`v1.0`）、播放状态、进度条、视频时长、开关与手动「下一节 ⏭」按钮；支持拖动位置和折叠为小胶囊。
- **自动播放静音兜底**：若浏览器拦截有声自动播放，可自动尝试静音起播并给出提示（点击播放器音量图标即可恢复声音）。
- **实时同步设置**：点击浏览器工具栏扩展图标即可调整所有选项，修改后无需刷新页面即可生效。
- **无视频页面自动衔接（可开关）**：确认当前页无视频后可自动按倒计时进入下一节；内置连续 10 页无视频保护上限，也可随时在倒计时期间点击「取消」停留当前页，或在弹窗中关闭该选项。
- **边界克制**：仅处理播放与切节衔接，**不会**自动答题、修改倍速/进度。

## 在 Edge 中安装步骤

1. 如果你收到的是压缩包 `chaoxing-auto-next-v1.0.zip`，先将它**解压到一个固定文件夹**（加载后请勿删除或移动该文件夹，否则扩展会失效）。
2. 打开 Microsoft Edge，在地址栏输入并访问：
   ```text
   edge://extensions/
   ```
3. 打开页面左下角或右上角的 **「开发人员模式」** 开关。
4. 点击 **「加载解压缩的扩展」** 按钮。
5. 选择解压出来的文件夹：
   ```text
   chaoxing-auto-next
   ```
   （确保该文件夹内直接包含 `manifest.json`。）
6. 安装完成后，刷新已打开的超星课程学习页面即可看到右下角的悬浮状态窗（标题显示 **`超星自动连播 v1.0`**），也可在右上角扩展图标中调整设置。

## 更新扩展后如何生效

如果你更新了本扩展文件夹内的代码：

1. 打开 `edge://extensions/`，找到 **「超星慕课自动连播助手」** 卡片。
2. 点击卡片右下角的 **刷新图标（⟳）** 重新加载扩展。
3. 回到超星学习页面按 `F5` 刷新页面即可生效。

## 可选建议：允许有声自动播放

如果你希望切换下一节后直接**有声**自动开始播放，而不是触发静音兜底，可以在 Edge 设置中放行媒体自动播放：

1. 地址栏打开：
   ```text
   edge://settings/content/mediaAutoplay
   ```
2. 将「控制音频和视频是否自动在网站上播放」设为 **「允许」**（或将你的超星/学校域名加入允许列表）。

## 目录结构

```text
chaoxing-auto-next/
├─ manifest.json   # Manifest V3 扩展清单
├─ defaults.js     # 共享配置项与跨 frame 消息常量
├─ content.js      # 多层 iframe 协同、视频监听与自动连播逻辑
├─ hud.css         # 右下角状态浮窗样式
├─ popup.html      # 工具栏弹窗界面
├─ popup.css       # 工具栏弹窗样式
├─ popup.js        # 弹窗设置读写与实时同步
├─ icons/          # 16 / 48 / 128 扩展图标
└─ README.md       # 使用说明
```

<!-- mergereef:begin -->

[![MergeWild · rainforest · commit authors · @JunAn-JuNan Commit 72fc304](.mergereef/reef.svg)](https://junan-junan.github.io/MergeWild/?view=1&repo=JunAn-JuNan%2Fchaoxing-auto-next&mode=commits&theme=rainforest&pool=native&seed=3)

[![@JunAn-JuNan](.mergereef/animals/macaw.svg "@JunAn-JuNan · Commit 72fc304")](https://github.com/JunAn-JuNan "@JunAn-JuNan · Commit 72fc304")

<!-- mergereef:end -->
