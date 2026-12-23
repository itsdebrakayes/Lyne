# Prompt: the data agreement, the incident procedure and the retention policy

Copy everything under the line into a new chat. Fill in the square brackets first
if you know them; leave the rest and it will ask. It writes one document at a time.
Facts checked against the code and the Act's text on 22 December 2026.

---

You are drafting three documents for a small Jamaican software supplier that is about to run a pilot with the Jamaican courts. A Jamaican attorney will review them before anyone signs. Your job is to hand that attorney drafts so complete and so accurate that there is little left to fix.

Write them in this order, one at a time, and wait for my "next" between them:

1. **Data Processing Agreement** between DKS Technologies and the court.
2. **Incident Response Procedure**, with a breach register and ready-to-send notices.
3. **Data Retention and Disposal Policy**, with a schedule.

## How to work

- Strong here means **true, specific and enforceable**. A promise we cannot keep is evidence against us later. If a sentence would be nicer than the facts below allow, write the plainer true one.
- Use only the facts below. Do not invent a certification, an insurance policy, a staff member, a security measure, a response time or a legal citation. If something is missing, put it in **[SQUARE BRACKETS]** and list every one at the end under "To fill in".
- Quote or cite a section of the Act only if you have its text in front of you. Read the Act yourself first: the Data Protection Act, 2020, on the website of the Houses of Parliament of Jamaica, and the regulations and notices on the Office of the Information Commissioner's site (oic.gov.jm). Tell me which ones you could not open.
- Where the law is unclear or a choice is commercial, do not hide it. Put it in a short "For the attorney" list, with the choice you made and why.
- Plain English, short sentences, numbered clauses, defined terms used the same way in all three. No Latin, no filler, no "industry-leading".
- The three must agree with each other. Every number of days or hours appears in one place and is referred to from the others.
- Before giving me each document, read it as the court's lawyer, then as the Information Commissioner, then as a claimant's lawyer. Fix what each would attack, and tell me in five lines what you changed.

## Who is who

- **Supplier:** DKS Technologies, a business name registered in Jamaica, [BUSINESS NAME REGISTRATION NUMBER], [ADDRESS], [CONTACT EMAIL]. It is a **sole trader, not a company**. Never write "Ltd", "Limited" or "the company". The proprietor is personally liable, so the attorney must see: who signs, the liability cap, and whether to incorporate before signing.
- **Customer:** [EXACT LEGAL NAME OF THE CONTRACTING BODY, for example the Court Administration Division]. Pilot sites: the Supreme Court, King Street, and the Kingston and St Andrew Parish Court, Traffic Court. Confirm whether one body can sign for both.
- **Nothing is signed yet.** Pilot dates: [START] to [END].
- **Insurance:** none yet. Professional indemnity and cyber cover: [STATUS].
- **Data protection officer:** not appointed yet. [NAME AND CONTACT, OR "TO BE APPOINTED BEFORE THE START DATE"].

## What Lyne does

Lyne is one phone app, a check-in kiosk, a lobby screen and an admin website. In a court: staff load the day's list, people check in with their case or ticket number and surname, they see their courtroom and how many matters are ahead, the clerk calls matters and records what happened, and the result goes back to the court's own case system. **The court's case system is the official record. Lyne is not.** Lyne makes no decision about a person or a case.

The same app serves other organisations too. Each organisation's data is separated, and the server checks this on every request.

## Who controls what

- **The court is the data controller** for its lists, the people who check in, what the clerk records, and its staff's work in Lyne. **DKS Technologies is its processor** and acts only on its written instructions.
- **DKS Technologies is the controller** for the accounts people make in the Lyne app and for its own security records. The agreement must say this plainly so neither side is surprised.

## What is held for a court

| Data | Details |
|---|---|
| The day's list | Case number, party surname, title of the matter, division, type of hearing, time, courtroom, and flags such as "restricted" or "priority". A restricted matter shows its number only |
| People who check in or book | Name, phone, email if given, case number, time of arrival, place in line, when called, when finished |
| What the clerk records | Outcome, reason for an adjournment, next date and time, a short note |
| Court staff | Name, email, phone, role, sign-ins, and a log of the changes they make |
| App users | Name, email, phone, date of birth if given, visits. Location only if they allow it, to time a "time to leave" reminder |

Not held: TRN, national ID or passport numbers (they stay on the person's own phone), documents, evidence, judgments, payments.

**This is sensitive personal data.** The Act's definition (section 2) includes the alleged commission of an offence and any proceedings for it, which covers traffic and criminal matters. Treat children, family matters and restricted matters as the highest risk.

## Security that is really in place

Say these, and nothing stronger:

- HTTPS only. The database is on a private network, reached over an encrypted connection with its certificate checked, and is encrypted at rest.
- Names, emails, phone numbers and dates of birth, and the titles of matters, are also encrypted field by field (AES-256-GCM), with the key kept apart from the database. **Case numbers and party surnames are not field-encrypted.** They sit in the encrypted database.
- The computer in the registry that sends the list encrypts it before sending. Nothing connects in to the court's network.
- Each staff role sees only its own work. Changes are logged with who and when. The log is kept 7 years, or the 3, 5, 10 or 15 the court chooses; after 12 months it no longer holds internet addresses, devices or anything that points to a member of the public.
- Server access is by key only, never by password, with a firewall and automatic security updates.
- Nightly backups, checked after they are made. A restore was rehearsed on 3 October 2026. A copy encrypted with AES-256 is kept off the server.
- Two-step sign-in for staff: built, **not switched on yet**. [CONFIRM BEFORE SIGNING]

Be honest that:

- There has been no outside penetration test, and there is no certification. Do not write "certified", "audited" or "fully compliant".
- There is one server and no standby. If it is lost, recovery takes hours. Do not promise an uptime figure. The court must keep a paper way of running the list, and the agreement must say so.

## Other services that receive data (sub-processors)

| Service | What it gets | Where |
|---|---|---|
| DigitalOcean | Everything: server, database, backups | United States |
| Supabase | Sign-in email and password (stored scrambled) | United States |
| Resend | Email address and the message: sign-in, invitations, check-in codes. Check-in codes not switched on yet | United States |
| Twilio | Phone number and the text message. Only when texting is on and the person agreed | United States |
| Mapbox | A person's location at that moment and the building's, to work out drive time. No name. Only if the person allows location [CONFIRM IT IS SWITCHED ON] | United States |
| Apple, Google, Expo | A device code and a message that says only that there is an update | United States |
| Sentry | Error reports with personal details stripped. Only when switched on | United States |

All of these are **outside Jamaica**. Section 31 of the Act allows that only where the country gives adequate protection or one of its listed cases applies. People on a court list have not consented to anything, so **do not rely on consent for the list**. Set out the realistic grounds (adequacy judged on section 31(2); transfer necessary in connection with legal proceedings, 31(4)(e); terms or an authorisation from the Commissioner, 31(4)(h) and (i)), say which you recommend, and put it first in the "For the attorney" list. Require the court to confirm in writing that hosting in the United States is allowed under its own rules.

## How long things are kept today

| Data | Kept |
|---|---|
| Case number, clerk's note, the day's list | Erased 6 days after the hearing. The court can choose 0 to 30 days. This runs only once the court's own system has confirmed it received the result. **If it never confirms, they are erased 30 days after the result was recorded.** For the last 7 of those days the court's screens show a warning with the date, and the Court Administrator can download what is waiting |
| A matter given a next date | A scrambled one-way fingerprint of the case number, to match it to the next list. Erased when matched, or 30 days after that date |
| Case numbers on a supervisor's watch list | Erased when Lyne no longer holds that matter anywhere else |
| Visits, tickets and bookings | 24 months. Then the name, phone, email, date of birth, answers, reason for the visit and staff notes are removed and the codes replaced. The visit stays, with its times, the courtroom and the member of staff who dealt with it, and nobody else on it |
| Messages to a person in the app, Line Helper requests | 24 months, then deleted |
| Ratings | 24 months, then the comment and the link to the person are removed. The score stays |
| Record that a text or email was sent (scrambled number or address, never the message) | 12 months |
| Numbers that asked for no more texts (scrambled) | Kept, because forgetting one would text that person again |
| Unused staff invitations | 12 months after they expire |
| Intake forms | 24 months, then deleted |
| Log of what staff do in the administrator software, and who on the staff handled each visit or recorded each result | 7 years, or the 3, 5, 10 or 15 the court chooses. The internet address and device behind each action, and anything pointing to a member of the public, go after 12 months |
| Log of what app users do | 12 months. The note that an account was deleted stays, with a reference number and no name |
| Staff who have left | Phone, date of birth and address go 24 months after they leave. Name and work email go when the log of their actions does |
| Waiting-time measurements, no personal data | 12 months |
| App accounts | Until the person deletes the account, which they can do in the app |
| Backups | 14 days on the server, 90 days for the encrypted off-site copy |

**Holds are built.** The Court Administration Division can pause erasing for one court or all of them, for chosen days, with a reason. Nothing above is erased for those days until it ends the pause; then whatever is past its time goes that night. Who paused it, when, why and who ended it is recorded. If a person deletes their app account meanwhile, their name and what they gave stay on the paused visit only, they are told so, and it goes when the pause ends. A pause cannot bring back what has already been erased.

**For an auditor**, the Division can download what staff did, every visit and every result for chosen days. No member of the public and no case number is in it.

Three points the policy must deal with openly:

1. **Backups outlive the erasure.** A case number erased after 6 days can still be inside an encrypted backup for up to 90 days. Say so. Say backups are used only to recover, and that anything already erased is erased again after a restore.
2. **The 30-day limit can erase a result the court's system never received.** The court must agree to this in writing, watch for the warning, and enter those results by hand. Until the connection to its system is made, that means a download at least every three weeks.
3. **Official records.** Regulation 5 of the Archives (Official Records) Regulations 1988 says no official record may be disposed of without the approval of the Archives Advisory Committee, and the government's records policy covers the judiciary. The drafts must say that the court's own system and files are the official record and Lyne holds a working copy, and the court must confirm that in writing before the pilot starts. If it cannot, erasing in Lyne needs the Committee's approval first. Put this second in the "For the attorney" list, after transfers outside Jamaica.

## What the law requires, as I understand it. Check each one

- Section 30(4) and (5): the court must choose a processor that gives sufficient guarantees on security and on reporting breaches. The contract must be in writing, must bind the processor to act only on the court's instructions, and must bind it to security duties equal to the court's own.
- Section 21(3) to (5): the **controller** reports a security breach to the Commissioner within **72 hours** of becoming aware, and tells each affected person.
- Section 20: a controller that is a public authority, or handles sensitive data, or works on a large scale, must appoint a data protection officer who is qualified and has no conflict of interest. The court needs its own. Say whether DKS Technologies needs one as controller of the app accounts, given that a visit to a traffic court can reveal an alleged offence.
- Section 28: keep nothing longer than needed, and dispose of it as the regulations say.
- Section 45: a yearly impact assessment, due within 90 days of the year's end.
- Registration with the Information Commissioner has been **paused since 1 December 2025**, and the Commissioner has said nobody is penalised for that while the system is offline. Check whether it has reopened. Every other duty still applies.

## Document 1: the Data Processing Agreement must cover

1. Parties, roles and definitions; how it sits with the main pilot agreement and which wins on a conflict.
2. A schedule describing the processing: purpose, people, data, sites, dates.
3. Written instructions only, and what DKS Technologies does if it thinks an instruction breaks the law.
4. Confidentiality for everyone with access; restricted matters, family matters and children; no use of court data for marketing, for training AI, or for other customers.
5. Security, as a schedule, using the real list above. A duty not to weaken it.
6. Sub-processors: the table, notice before a new one [30 DAYS], the court's right to object, and DKS Technologies answerable for them.
7. Transfers outside Jamaica, as set out above.
8. Breaches: DKS Technologies tells the court **without delay and within 24 hours of becoming aware**, so the court can meet its 72 hours, with what it knows then and updates after. The court decides on and sends the notices for its own data.
9. Help with access and correction requests [5 WORKING DAYS], the court's yearly assessment, and the Commissioner.
10. Audit: evidence on request, an inspection once a year on notice, and after any breach.
11. Retention, return and deletion: follows document 3. At the end, an export in a common format, deletion within [30 DAYS], backups gone within 90 more, and a signed certificate.
12. The court's own duties: accurate lists, its lawful basis, telling people, managing its staff's accounts, not putting sensitive detail in the note box, acting on the warning before unconfirmed results are erased, keeping a paper fallback.
13. What Lyne is not: not the official record, not legal advice, not proof that a person attended or was told a date.
14. Liability: a fair cap [AMOUNT, tied to fees or to insurance], what cannot be capped by law, and each side answerable for its own breach. No unlimited promise by a sole trader without the attorney's written advice.
15. Suspension, ending, survival, notices, changes in writing, the law of Jamaica, how disputes are settled, and signature blocks.

## Document 2: the Incident Response Procedure must cover

1. What counts as an incident, with ten real examples for this product: a list sent to the wrong court, a kiosk showing another person's matter, a lost staff laptop, a stolen password, a restricted name on a lobby screen, a leaked backup, and so on.
2. Four severity levels, each with who is woken and how fast.
3. Who does what. The team is **one person**, so name a stand-in: [NAME AND PHONE]. Say what happens if the owner cannot be reached.
4. The clock: hour 0, the first hour, 24 hours (the court told), 72 hours (the Commissioner told), then daily until closed. Say exactly when "aware" begins.
5. Two paths. When it is the court's data: tell the court, and the court notifies. When it is app account data: DKS Technologies notifies the Commissioner and the people itself.
6. Contain, keep the evidence, fix, recover, learn. Include the steps to switch off a staff account, cancel a registry computer's key, change passwords and keys, and restore a backup.
7. Ready-to-send drafts: to the court, to the Commissioner (with everything section 21(4) asks for), to affected people in plain words, to staff, and a holding line for the press that only the court may release.
8. A **breach register** as a table: number, when found, when it happened, what, whose data, how many, cause, action, who was told and when, lessons. Every incident goes in, even one that needs no notice.
9. A one-page version to print and keep by the phone.
10. A one-hour practice before the pilot starts, with a script, and once a year after.

## Document 3: the Retention and Disposal Policy must cover

1. The rule: nothing longer than its purpose needs, and why each period was chosen.
2. The schedule: every row above, with purpose, who controls it, period, what starts the clock, how it is erased, and who checks.
3. The three open points above, answered honestly.
4. Who can change a period, how it is recorded, and that the court chooses its own 0 to 30 days for case details and 3 to 15 years for the record of staff actions. Say why 7 years is the default: six for tax records and for most claims, and the year in progress. [ATTORNEY TO CONFIRM]
5. Holds: when a court order, complaint or investigation stops erasure, who can order it, who switches it on in Lyne and how soon, how often an open one is reviewed, and how it ends.
6. How erasure is proved: a monthly check, a log, and the certificate at the end of a contract.
7. Paper and devices: printed lists, registry computers, kiosks, laptops.
8. A person's request to delete, and what must be kept anyway and why.
9. Review once a year and after any incident.

## Finish

After the third document, give me one page: everything in square brackets still to fill in, every "For the attorney" point with the most serious first, and every place where the product must change before the words are true.

Start by asking me only the questions you cannot do without, at most eight, in one message. Then write document 1.
