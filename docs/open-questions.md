# Owner decisions

M0 documentation and local synthetic work proceed on these defaults.

| Owner decision | Recommended default | Blocked until decided |
| --- | --- | --- |
| Is the services module approved as the template for later features? | Review the final diff and reproduce the isolation failure in a disposable database before signing off. | M0 owner gate and start of M1 |
| Who supplies and approves the consent text and where can sensitive records and private attachments be stored? | Use clearly labeled synthetic consent copy and local storage fakes until counsel and the owner approve the real wording and the hosting and storage arrangements. | T1-06 legal copy, T1-07 live storage and handling any real records |
| Who supplies authorized ICD-10 and Egyptian drug data and approves medical-facing rules? | Use small synthetic fixtures and keep imported data and clinical criteria behind owner and clinician approval. | Real data import in T1-16/T1-21 and live clinical use of T1-18/T1-22/T1-23 |
| Which live messaging provider and sender may be used? | Implement cloud messaging and SMS interfaces with local fakes. Choose and provision the live sender after approval. | Live OTP, messaging and SMS in T2-03/T2-06/T2-09 |
| Should booking collect a deposit and which provider is authorized? | Default deposit off. Cover the optional flow with a fake provider. | Live deposit integration in T2-10 |
| Who can enroll staff when the system is used with real records? | Keep bootstrap and invitation delivery controlled by the clinic owner during local evaluation. Approve the production onboarding and account recovery policy before enabling real staff accounts. | Live staff onboarding based on T0-10 |
