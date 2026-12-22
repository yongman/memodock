// Chrome localizes manifest strings itself. Read the packaged catalogs directly
// for the popup, options and menus so they can follow an explicit preference.
async function catalog(directory) {
  const response = await fetch(chrome.runtime.getURL(`_locales/${directory}/messages.json`));
  return response.json();
}

export function chooseLanguage(saved, browser) {
  if (saved === "en" || saved === "zh-CN") return saved;
  return /^zh(?:-|$)/i.test(browser) ? "zh-CN" : "en";
}

export async function loadLanguage() {
  const { language } = await chrome.storage.local.get("language");
  const locale = chooseLanguage(language, chrome.i18n.getUILanguage());
  const english = await catalog("en");
  const messages = locale === "zh-CN" ? await catalog("zh_CN").catch(() => english) : english;
  const text = key => messages[key]?.message || english[key]?.message || english.requestError.message;
  return { locale, text };
}

export function translatePage({ locale, text }) {
  document.documentElement.lang = locale;
  for (const node of document.querySelectorAll("[data-i18n]")) {
    node.textContent = text(node.dataset.i18n);
  }
  for (const attribute of ["title", "aria-label", "placeholder"]) {
    const key = `data-i18n-${attribute}`;
    for (const node of document.querySelectorAll(`[${key}]`)) {
      node.setAttribute(attribute, text(node.getAttribute(key)));
    }
  }
}
