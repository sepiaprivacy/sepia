# The other questions of both stores

The privacy answers are in [privacy.md](privacy.md). `apple.json` holds the App Store's age rating in the form `eas metadata:push`
sends. This page is for the forms that have no file.

## App Store Connect

| Question | Answer |
|---|---|
| Primary language | English (U.S.) |
| Bundle ID | com.sepiaprivacy.app |
| Category | Utilities, second Productivity |
| Price | Free, with in-app purchases |
| Countries | Start with the United States. In the EU the store shows a trader's address and phone number, and the letters rest on other laws |
| Content rights: third-party content | Yes: listings and replies about the person themselves, shown to them alone |
| Age rating questionnaire | None and no to everything. Then "Override to higher age rating": **18+**, because the terms are for adults |
| Made for Kids | No |
| Encryption | Answered in the build (`usesNonExemptEncryption: false`): only what the system and https provide |
| Advertising identifier | Not used |
| Regulated medical device | No |
| License agreement | Our own, once counsel has reviewed it: [App Information, License Agreement, Edit](https://developer.apple.com/help/app-store-connect/manage-app-information/provide-a-custom-license-agreement), a custom one for every chosen country, with the text of https://sepiaprivacy.com/terms. Its section 14 has [what Apple asks of a custom one](https://www.apple.com/legal/internet-services/itunes/appstore/dev/minterms/). So one text counts, the one the app and the description link to. Until then no version is submitted |
| Version release | By hand after approval; later versions in phases |

## Play Console, App content

| Question | Answer |
|---|---|
| App or game, free or paid | App, free, with in-app purchases |
| Category, tags | Tools. Tags: privacy |
| Privacy policy | https://sepiaprivacy.com/privacy |
| Ads | No |
| App access | Restricted: the text in [google/app-access.txt](google/app-access.txt) |
| Content rating (IARC) | Category "Utility, productivity, communication or other". No violence, sexuality, language, controlled substances, gambling. Users cannot interact or exchange content. It does not share the phone's location. It sells digital goods (subscriptions) |
| Target audience | 18 and over. Not appealing to children by design |
| News app, health features, financial features, government app | No to each |
| Advertising ID | Not used; the permission is not in the app |
| Data safety | [privacy.md](privacy.md) |
| Account deletion URL | https://sepiaprivacy.com/delete-account |
| Countries | United States first |
| Contact details in the listing | support address privacy@sepiaprivacy.com, website https://sepiaprivacy.com. Google shows an organization's legal name, address, email and phone number |
