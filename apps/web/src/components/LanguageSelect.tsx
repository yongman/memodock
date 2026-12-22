import { setLocale, t, useLocale } from '../i18n.js';

export function LanguageSelect() {
  const locale = useLocale();
  return (
    <select
      className="compact-select language-select"
      aria-label={t('Language')}
      value={locale}
      onChange={event => setLocale(event.target.value === 'zh-CN' ? 'zh-CN' : 'en')}
    >
      <option value="en" lang="en">English</option>
      <option value="zh-CN" lang="zh-CN">简体中文</option>
    </select>
  );
}
