import { DEFAULT_LOCALE, translate } from "@clinic-os/i18n"
import { createRoot } from "react-dom/client"

const appName = translate(DEFAULT_LOCALE, "app.name")
const rootElement = document.getElementById("root")

if (rootElement === null) {
  throw new Error("Missing root element")
}

document.title = appName
createRoot(rootElement).render(<h1>{appName}</h1>)
