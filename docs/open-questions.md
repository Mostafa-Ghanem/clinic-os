# Owner decisions

M0 documentation and local synthetic work proceed on these defaults.

| Owner decision | Recommended default | Blocked until decided |
| --- | --- | --- |
| Is the services module approved as the template for later features? | Review the final diff and reproduce the isolation failure in a disposable database before signing off. Hermes checks the specific source each packet imitates and may start it once its technical dependencies merge. | Final M1 completion |
| Who supplies and approves the consent text and where can sensitive records and private attachments be stored? | Use clearly labeled synthetic consent copy and local storage fakes until counsel and the owner approve the real wording and the hosting and storage arrangements. | T1-06 legal copy, T1-07 live storage and handling any real records |
| From which age may a patient consent alone? | The plan uses 18. A guardian signs for anyone younger. Civil majority in Egypt is 21, so counsel must confirm the age. | Consent rules used with real records |
| May reception give discounts, and is there a limit? | Reception may enter a discount when adding a charge. Every discount is recorded in the audit history and visible to the owner. There is no limit. | Nothing. A limit would need a small change to T1-26 |
| May a patient be added when the day is full? | No. A walk-in takes a free slot, and the owner adds extra hours when the day is full. | Nothing. Overbooking would need a schema change |
| Who records vital signs? | Doctors only, together with the visit. | Nothing. Nurse entry is a later feature |
| Who supplies authorized ICD-10 and Egyptian drug data and approves medical-facing rules? | Use small synthetic fixtures and keep imported data and clinical criteria behind owner and clinician approval. | Real data import in T1-16/T1-21 and live clinical use of T1-18/T1-22/T1-23 |
| Which live messaging provider and sender may be used? | Implement cloud messaging and SMS interfaces with local fakes. Choose and provision the live sender after approval. | Live OTP, messaging and SMS in T2-03/T2-06/T2-09 |
| Should booking collect a deposit and which provider is authorized? | Default deposit off. Cover the optional flow with a fake provider. | Live deposit integration in T2-10 |
| Who can enroll staff when the system is used with real records? | Keep bootstrap and invitation delivery controlled by the clinic owner during local evaluation. Approve the production onboarding and account recovery policy before enabling real staff accounts. | Live staff onboarding based on T0-10 |
| Who controls first-release backups and operator recovery? | Assign a trusted operator, authorize the encrypted backup location and retention, validate private media permissions and run the hosted restore and operator recovery drills before real records. | Production recovery and real data |
| Which bot check protects booking codes, and what SMS volume is acceptable? | Startup refuses live SMS without a bot check, and the web form can already send a token. Ceilings are 60 texts an hour and 200 a day per clinic, 300 an hour and 1000 a day in total. At a ceiling, new online bookings stop until the window ends. | Live SMS |
| Who holds the backup encryption key? | Archives are encrypted and the key is supplied by the operator. Proposal: two named holders, each with a copy kept apart from the archives, and a new key at least yearly while old keys stay available for retained archives. A lost key cannot be recovered. | First backup of real records |
| What is the trusted ingress topology? | Local work uses the transport peer. Production refuses to start until the trusted relay addresses are declared. The relay must strip client forwarding headers and set one verified address. | Any production start |
| May prescription links be followed outside staff sessions? | Keep links staff-only with normal tenant auth and access checks. Owner, privacy review and clinician approval are needed to authorize any patient-facing share channel. | External sharing |
