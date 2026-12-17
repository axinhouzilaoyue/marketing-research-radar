import { Select } from "../ui/Controls";
import { setFontPreference, useFontPreference } from "../../lib/local-state";
import { t } from "../../lib/i18n";

/** The reader's font: the site's default or the browser's own (我的 page and the desktop 更多 menu). */
export function FontSelect() {
  const font = useFontPreference();
  return (
    <Select aria-label={t("字体")} value={font ?? "system"} onChange={(e) => setFontPreference(e.target.value === "browser" ? "browser" : null)}>
      <option value="system">{t("网站字体")}</option>
      <option value="browser">{t("浏览器字体")}</option>
    </Select>
  );
}
