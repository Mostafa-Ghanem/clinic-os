import { createRef } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { Button, Input, Select } from "./controls.tsx"

describe("accessible input primitives (SSR)", () => {
  it("renders Button with default type=button, disabled, variants, focus style, and React 19 ref", () => {
    const ref = createRef<HTMLButtonElement>()
    const saveMarkup = renderToStaticMarkup(
      <Button ref={ref} disabled className="ms-2">
        حفظ
      </Button>,
    )

    expect(saveMarkup).toContain('type="button"')
    expect(saveMarkup).toContain("disabled")
    expect(saveMarkup).toContain("focus-visible:outline-3")
    expect(saveMarkup).toContain("ms-2")
    expect(saveMarkup).toContain(">حفظ</button>")

    const submitMarkup = renderToStaticMarkup(
      <Button type="submit" variant="danger">
        حذف
      </Button>,
    )
    expect(submitMarkup).toContain('type="submit"')
    expect(submitMarkup).toContain("bg-danger-solid")
    expect(submitMarkup).toContain(">حذف</button>")

    const secondaryMarkup = renderToStaticMarkup(
      <Button variant="secondary">إلغاء</Button>,
    )
    expect(secondaryMarkup).toContain('type="button"')
    expect(secondaryMarkup).toContain("bg-surface")
  })

  it("renders Input linked by for/id, aria-invalid, aria-describedby, error text, disabled, and fallback useId", () => {
    const ref = createRef<HTMLInputElement>()
    const markup = renderToStaticMarkup(
      <Input
        ref={ref}
        id="patient"
        label="الاسم"
        error="راجع البيانات المدخلة"
        disabled
      />,
    )

    expect(markup).toContain('<label for="patient"')
    expect(markup).toContain(">الاسم</label>")
    expect(markup).toContain('id="patient"')
    expect(markup).toContain('aria-invalid="true"')
    expect(markup).toContain('aria-describedby="patient-error"')
    expect(markup).toContain('id="patient-error"')
    expect(markup).toContain("راجع البيانات المدخلة")
    expect(markup).toContain("disabled")
    expect(markup).toContain("focus-visible:outline-3")

    const autoIdMarkup = renderToStaticMarkup(<Input label="الاسم" />)
    const forMatch = /for="([^"]+)"/.exec(autoIdMarkup)
    expect(forMatch?.[1]).toBeTruthy()
    expect(autoIdMarkup).toContain(`id="${forMatch?.[1]}"`)
    expect(autoIdMarkup).not.toContain('aria-invalid="true"')
  })

  it("renders native Select with localized choose label, selected option, disabled propagation, and focus style", () => {
    const ref = createRef<HTMLSelectElement>()
    const markup = renderToStaticMarkup(
      <Select
        ref={ref}
        id="kind"
        label="النوع"
        chooseLabel="اختر نوع الخدمة"
        value="follow"
        onChange={() => {}}
        disabled
        options={[
          { value: "consult", label: "كشف" },
          { value: "follow", label: "متابعة" },
          { value: "proc", label: "إجراء", disabled: true },
        ]}
      />,
    )

    expect(markup).toContain('<label for="kind"')
    expect(markup).toContain("<select")
    expect(markup).toContain('id="kind"')
    expect(markup).toContain("disabled")
    expect(markup).toContain("focus-visible:outline-3")
    expect(markup).toContain('<option value="">اختر نوع الخدمة</option>')
    expect(markup).toContain('<option value="consult">كشف</option>')
    expect(markup).toContain(
      '<option value="follow" selected="">متابعة</option>',
    )
    expect(markup).toContain('<option value="proc" disabled="">إجراء</option>')
  })
})
