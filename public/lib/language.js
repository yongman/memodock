const chinese = {
  "MemoDock personal knowledge base": "MemoDock 个人知识库",
  "MemoDock home": "MemoDock 首页",
  "Ready": "准备就绪",
  "Personal library · Quick capture": "个人知识库 · 捕获优先",
  "Save what you find to your Inbox.": "把看到的内容，留在自己的收件箱。",
  "Share text, links, images, or PDFs from Android. Offline captures sync when you reconnect.": "从 Android 分享菜单发送文本、链接、图片或 PDF。离线时内容保存在本机，网络恢复后自动同步。",
  "Add to home screen": "安装到主屏幕",
  "Quick capture": "快速记录",
  "Save to Inbox": "保存到收件箱",
  "Title": "标题",
  "Give this item a title": "给这条记录一个标题",
  "Text or link": "内容或链接",
  "Paste text, a URL, or write a note": "粘贴文本、URL，或写下你的想法",
  "Source URL": "来源 URL",
  "Choose files": "选择文件",
  "Attachments": "附件",
  "Recent items": "最近内容",
  "Inbox": "收件箱",
  "Refresh": "刷新",
  "Search": "搜索",
  "Search titles, text, and sources": "搜索标题、正文和来源",
  "AI Q&A": "AI 问答",
  "Ask your library": "向你的内容提问",
  "What have I saved about reading lately?": "例如：我最近保存了哪些关于阅读的内容？",
  "Ask": "询问",
  "Retry sync": "重试同步",
  "Language": "语言",
  "Shares received: {count}. Save to Inbox to keep this draft.": "已接收 {count} 条分享内容，点击保存到收件箱。",
  "Already in Inbox. Duplicate skipped.": "这条内容已经在收件箱中，已避免重复保存",
  "Saved on this device. Syncing…": "已保存到本机队列，正在同步",
  "Offline. Saved on this device.": "离线，内容保存在本机",
  "Synced": "已同步",
  "Syncing · {count}": "同步中 · {count} 条",
  "Pending sync: {count}": "{count} 条待同步",
  "No items yet. Share from Android or capture a note above.": "还没有内容。可以从 Android 分享菜单发送一条内容，或在上方快速记录。",
  "Untitled item": "未命名记录",
  "(No body text)": "（无正文）",
  "Searching…": "搜索中…",
  "No matches found": "没有找到匹配内容",
  "Thinking…": "思考中…",
  "AI unavailable. Your items are in the Inbox. Configure the API and try again.": "当前无法连接 AI 服务。你的内容仍已保存在收件箱，配置 API 后可以再次提问。",
  "No answer generated": "没有生成回答",
  "Citations": "引用",
  "Source": "来源",
  "Note opened": "已打开笔记",
  "Note unavailable. It may have been deleted or still be waiting to sync.": "找不到这条笔记，可能已被删除或尚未同步",
  "Pending": "待同步",
  "Syncing": "同步中",
  "Sync failed": "同步失败",
  "Indexed": "已索引",
  "0 pending": "0 条待同步"
};

function initialLanguage() {
  try {
    const saved = localStorage.getItem("memodock-language");
    if (saved === "en" || saved === "zh-CN") return saved;
  } catch {
    // Use the browser language if preferences are unavailable.
  }
  return /^zh(?:-|$)/i.test(navigator.language) ? "zh-CN" : "en";
}

export let locale = initialLanguage();

export function t(source, count) {
  const text = locale === "zh-CN" ? chinese[source] || source : source;
  return count === undefined ? text : text.replace("{count}", Number(count).toLocaleString(locale));
}

export function showMessage(node, source, count) {
  node.dataset.text = source;
  if (count !== undefined) node.dataset.count = count;
  node.textContent = t(source, count);
}

export function applyLanguage(next) {
  locale = next === "zh-CN" ? next : "en";
  document.documentElement.lang = locale;
  document.querySelector('link[rel="manifest"]').href = locale === "en" ? "/manifest.en.webmanifest" : "/manifest.webmanifest";
  for (const node of document.querySelectorAll("[data-text]")) {
    node.textContent = t(node.dataset.text, node.dataset.count);
  }
  for (const attribute of ["aria-label", "placeholder", "content"]) {
    for (const node of document.querySelectorAll(`[data-${attribute}]`)) {
      node.setAttribute(attribute, t(node.getAttribute(`data-${attribute}`)));
    }
  }
}
