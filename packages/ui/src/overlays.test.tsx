import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { Button } from "./controls.tsx"
import { Dialog, Toast } from "./overlays.tsx"

describe("Dialog and Toast overlays (SSR)", () => {
  it("renders a single caller button trigger for a closed dialog without exposing overlay content", () => {
    const markup = renderToStaticMarkup(
      <Dialog
        open={false}
        onOpenChange={() => {}}
        title="تأكيد الحذف"
        description="هل تريد حذف الخدمة؟"
        trigger={<Button>فتح</Button>}
        closeLabel="إغلاق"
      >
        <p>محتوى مخفي</p>
      </Dialog>,
    )

    const buttonMatches = markup.match(/<button\b/g) ?? []
    expect(buttonMatches).toHaveLength(1)
    expect(markup).toContain(">فتح</button>")
    expect(markup).toContain('aria-haspopup="dialog"')
    expect(markup).toContain('aria-expanded="false"')
    expect(markup).not.toContain("تأكيد الحذف")
    expect(markup).not.toContain("هل تريد حذف الخدمة؟")
    expect(markup).not.toContain("محتوى مخفي")
  })

  it("renders Toast safely on the server with localized region label, direction, and hidden closed content", () => {
    const rtlClosed = renderToStaticMarkup(
      <Toast
        open={false}
        onOpenChange={() => {}}
        title="تم حفظ الخدمة"
        description="تمت الإضافة بنجاح"
        closeLabel="إغلاق"
        viewportLabel="إشعارات"
        direction="rtl"
      />,
    )

    expect(rtlClosed).toContain('role="region"')
    expect(rtlClosed).toContain('aria-label="إشعارات"')
    expect(rtlClosed).toContain('dir="rtl"')
    expect(rtlClosed).toContain("end-4")
    expect(rtlClosed).not.toContain("Notifications")
    expect(rtlClosed).not.toContain("تم حفظ الخدمة")
    expect(rtlClosed).not.toContain("تمت الإضافة بنجاح")

    const ltrOpen = renderToStaticMarkup(
      <Toast
        open={true}
        onOpenChange={() => {}}
        title="Service saved"
        closeLabel="Close"
        viewportLabel="Alerts"
        direction="ltr"
      />,
    )

    expect(ltrOpen).toContain('aria-label="Alerts"')
    expect(ltrOpen).toContain('dir="ltr"')
  })
})
