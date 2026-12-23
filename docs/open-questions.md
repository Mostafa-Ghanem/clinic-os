# Owner decisions

M0 documentation and local synthetic work proceed on these defaults.

| Owner decision | Recommended default | Blocked until decided |
| --- | --- | --- |
| Is the services module approved as the template for later features? | Review the final diff and reproduce the isolation failure in a disposable database before signing off. Hermes checks the specific source each packet imitates and may start it once its technical dependencies merge. | Final M1 completion |
| Who supplies and approves the consent text and where can sensitive records and private attachments be stored? | Use clearly labeled synthetic consent copy and local storage fakes until counsel and the owner approve the real wording and the hosting and storage arrangements. | T1-06 legal copy, T1-07 live storage and handling any real records |
| Who supplies authorized ICD-10 and Egyptian drug data and approves medical-facing rules? | Use small synthetic fixtures and keep imported data and clinical criteria behind owner and clinician approval. | Real data import in T1-16/T1-21 and live clinical use of T1-18/T1-22/T1-23 |
| Which live messaging provider and sender may be used? | Implement cloud messaging and SMS interfaces with local fakes. Choose and provision the live sender after approval. | Live OTP, messaging and SMS in T2-03/T2-06/T2-09 |
| Should booking collect a deposit and which provider is authorized? | Default deposit off. Cover the optional flow with a fake provider. | Live deposit integration in T2-10 |
| Who can enroll staff when the system is used with real records? | Keep bootstrap and invitation delivery controlled by the clinic owner during local evaluation. Approve the production onboarding and account recovery policy before enabling real staff accounts. | Live staff onboarding based on T0-10 |
| Who controls first-release backups and operator recovery? | Assign a trusted operator, authorize the encrypted backup location and retention, validate private media permissions and run the hosted restore and operator recovery drills before real records. | Production recovery and real data |
| What is the trusted ingress topology? | Default to the transport peer. Any production relay must strip client forwarding headers, set a single verified address, and have an explicitly approved allowlist. | Forwarded-client mode at production ingress |
| May prescription links be followed outside staff sessions? | Keep links staff-only with normal tenant auth and access checks. Owner, privacy review and clinician approval are needed to authorize any patient-facing share channel. | External sharing |
