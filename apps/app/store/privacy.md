<!-- Written by apps/app/scripts/store-privacy.mjs from privacy.json. Change that file, not this one. -->
# The privacy answers for both stores

Type these into the two forms. They describe the hosted service at sepiaprivacy.com. Somebody who publishes their own copy of
the app answers for their own.

## App Store Connect: App Privacy

Definitions: [App privacy details](https://developer.apple.com/app-store/app-privacy-details/).

- Do you or your third-party partners collect data from this app? **Yes**
- Privacy policy: https://sepiaprivacy.com/privacy
- Privacy choices: https://sepiaprivacy.com/delete-account
- Every type below: linked to the user's identity **yes**, used for tracking **no**.

| Data type | Purposes | What it is here |
|---|---|---|
| Contact Info: Name | App Functionality | The legal name of the person, and other names they add. Letters, searches and opt-out forms use it. |
| Contact Info: Email Address | App Functionality, Developer's Advertising or Marketing | The sign-in address, addresses brokers may know the person by, and the address of someone they invite. Product news only if they tick the box. |
| Contact Info: Phone Number | App Functionality | Phone numbers the person adds, compared with listings on our side. No broker or site gets them. |
| Location: Coarse Location | App Functionality | Country, state and city, typed by the person, and cities they lived in. No street address is asked for, and the phone's location is never read. |
| Other Data: Other Data Types | App Functionality | Birth year or date, relatives' names, and whether a relative has the same name (with their birth year), if the person adds them. A birth detail goes only to a site whose opt-out form requires it. |
| User Content: Emails or Text Messages | App Functionality | The letters Sepia sends in the person's name and the replies to their Sepia mailbox. Not the person's own email: the app has no access to it. |
| User Content: Other User Content | App Functionality | The signed authorization, answers to the agent's questions, the household's name, and the record of what was done. |
| Identifiers: User ID | App Functionality | A random account id. RevenueCat gets it to know which account a plan belongs to. |
| Identifiers: Device ID | App Functionality | A notification token if alerts are turned on; the network part of the IP address and a label such as "Safari on iPhone" for each sign-in; the IP address and browser recorded with a signature. |
| Purchases: Purchase History | App Functionality, Analytics | Which plan was bought, where and until when. Never a card number. RevenueCat shows us totals of it, which both stores call analytics. |

"Developer's Advertising or Marketing" is there because of one thing: a person who ticks a box gets an occasional product email.

**Tracking: no.** No advertising, no advertising identifier, no analytics library, no list of tracking domains. One sentence of
Apple's definition needs an answer ready: tracking also "refers to sharing user or device data with data brokers"
([User privacy and data use](https://developer.apple.com/app-store/user-privacy-and-data-use/)). Sepia writes to data brokers for
one purpose, at the person's written request: to have them delete that person. It is a legal request about the person's own
record, not data given to a broker to use. The review notes say so in plain words. If App Review reads the sentence more
strictly, the answer is not to argue by silence: docs/store-review.md says what changes then.

## Google Play: Data safety

Definitions: [Provide information for the Data safety section](https://support.google.com/googleplay/android-developer/answer/10787469).

- Does your app collect or share any of the required user data types? **Yes**
- Is all of the user data collected by your app encrypted in transit? **Yes**
- Which ways to create an account does your app support? **Other: a link sent by email** (no username and password)
- Delete account URL: https://sepiaprivacy.com/delete-account
- Can users ask for some of their data to be deleted without deleting the account? **Yes**: single emails, details, listings and
  people they manage, in the app
- Processed ephemerally: **no**, for every type.

| Data type | Collected | Shared | Required or optional | Purposes |
|---|---|---|---|---|
| Personal info: Name | yes | yes | required | App functionality |
| Personal info: Email address | yes | yes | required | App functionality, Account management, Developer communications |
| Personal info: Phone number | yes | no | optional | App functionality |
| Location: Approximate location | yes | yes | required | App functionality |
| Personal info: Other info | yes | yes | optional | App functionality |
| Messages: Emails | yes | no | required | App functionality |
| App activity: Other user-generated content | yes | no | required | App functionality |
| Personal info: User IDs | yes | no | required | App functionality, Account management |
| Device or other IDs: Device or other IDs | yes | no | required | App functionality, Fraud prevention, security, and compliance |
| Financial info: Purchase history | yes | no | required | App functionality, Analytics |

**Shared: yes, on purpose.** Google does not count a transfer the person asked for after a clear disclosure, and every letter is
one. We say yes all the same, because brokers and people-search sites do get these details and nobody should learn it later.
Companies that work for us (OpenRouter, Postmark, Amazon Web Services, RevenueCat, Expo, our email provider) are service providers, which Google does not count as sharing.

## Not declared, and why

- **Photos.** Screenshots Sepia keeps are of people-search pages and forms, taken by our server. The app never opens the photo library or the camera.
- **Precise location.** The app has no location permission.
- **Contacts.** The app never opens the address book. An invited person's address is typed in, and is declared as an email address.
- **Payment info.** Apple, Google or Stripe take the payment. We never see the card.
- **Product interaction, crash data, diagnostics.** No analytics or crash-report library is in the app. Our server logs the address, the result and the time of each request, without what was in it.
- **Sensitive info, health.** Never asked for. A reply or a listing can mention anything, and comes from the broker or the site, not from the app.
