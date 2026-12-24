# Lane A: doctor and patient

Read [README.md](README.md) first. Suggested branch: `task/design-doctor`. Ports 3360 and 5360.

**Goal:** the doctor opens the day, brings the patient in, sees allergies and history, writes the visit and prescription on one page, and ends the visit.

## Files you own

- `apps/web/src/lanes/doctor.tsx`, `lanes/patients.tsx`, `lanes/medical.tsx` and their tests
- `apps/web/src/features/patients/**`, `features/visits/**`, `features/prescriptions/**`
- `apps/web/src/features/scheduling/doctor-home.tsx`, `doctor-day.tsx`, their tests, and the `home/` and `calendar/` folders beside them
- `apps/web/src/allergies.test.tsx`, `prescription-path.test.tsx`
- New: `apps/web/src/features/history/**`

## Packets, in order

### A1. Patient page header (S1)
- One fixed header: name, age, sex, phone in `Code`, then the allergy alert, chronic conditions and current medicines. It stays visible on every tab.
- Remove the internal record ID from the header and the summary. It means nothing to staff.
- Tabs become plain links that scroll inside their own row on a phone, or wrap. No sideways page scroll.
- Accept: all six allergy states still show words. A role without medical access is told so. A failed load offers a retry and never looks like "no allergies".

### A2. One history (S2)
- New `features/history`: join visits, prescriptions, attachments and consents from the existing requests into one `Timeline`, newest first, with filters as `Choice`.
- Load only what the role may read. Never send a request that will be refused.
- **Payments:** doctors do not see them. No payments filter and no request for that role. The owner has both permissions and may see them.
- If one source fails, show the others and say which one is missing.
- Accept: a row opens in place. Order is by date across sources. Tests cover merge order, a failed source and each role.
- The server has no combined request (B3 in the plan), so long files load in pages. Say "older" with a button. Do not load every page at once.

### A3. Visit beside the history (S3)
- At 1440 the visit form and the history sit side by side. At 390 a two-button switch moves between them without losing typed text.
- Keep the link to today's appointment, autosave, the leave warning, signing and addenda as they are.
- Vital signs in one row on a desk and three per row on a phone.
- "End visit" is the main action. It ends the appointment through the existing request in `features/visits/appointment.tsx`. Say plainly when notes are still unsaved.

### A4. Prescription inside the visit (S4)
- Medicine search uses `Combobox`. Keep the allergy and duplicate checks and their blocking behavior exactly.
- The sample-list notice stays visible beside the search.
- The current print page and its address stay. Printing is always light.

### A5. My day (S5)
- `/app/clinics/:id/home`: a large next patient with allergy state, then waiting and later patients. One main button, "bring patient in", which sends `in_room` and opens the visit.
- Use `doctorAction` for the allowed step. A doctor without a provider record sees no action.
- The server has no arrival time. Do not show an exact waiting time. Show the appointment time and "arrived".
- `doctor-day` (calendar) moves to the new look with the same actions.

### A6. The rest of the patient section
- Patient list, new patient form, health, consents, attachments and access history on the new look. Search first, then the list.

### A7. Pre-visit answers
- On the patient page or visit, when the appointment has a form: `GET /v1/clinics/:clinicId/appointments/:appointmentId/previsit-form` (`patients:read`). Schema: `previsitFormSchema` in `@clinic-os/shared/previsit`.
- `medical` is null for a role without `medical:read`. Say "you do not have permission", not "nothing was entered".
- Show the text as "written by the patient". Never copy an allergy from it into the record automatically.
- Lane B owns issuing the link and accepting or rejecting the answers.

## Stop and ask when
- An allergy, sign, or leave-warning rule would have to change.
- A screen needs a request that does not exist.
- Lane B needs a prop changed in `PatientFileLayout` or `AllergyBanner`.
