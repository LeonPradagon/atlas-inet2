import { Button } from "antd";
import { useState } from "react";

export function ThemeToggle() {
  const [dark, setDark] = useState(
    () => document.documentElement.dataset.bsTheme === "dark"
  );
  const label = dark ? "Aktifkan mode terang" : "Aktifkan mode gelap";

  function toggle() {
    const theme = dark ? "light" : "dark";
    document.documentElement.dataset.bsTheme = theme;
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", theme === "dark" ? "#101827" : "#f4f6f9");
    try {
      localStorage.setItem("atlas-theme", theme);
    } catch {
      /* Theme still works when browser storage is unavailable. */
    }
    setDark(!dark);
  }

  return (
    <Button
      aria-label={label}
      aria-pressed={dark}
      className="theme-toggle"
      onClick={toggle}
      title={label}
      htmlType="button"
    >
      <i
        aria-hidden="true"
        className={`bi ${dark ? "bi-sun" : "bi-moon-stars"}`}
      />
    </Button>
  );
}
