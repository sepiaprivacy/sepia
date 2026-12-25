/**
 * Said and agreed to before anything is sent, on every page that signs. App Review asks for it by name: "clearly disclose
 * where personal data will be shared with third parties, including with third-party AI, and obtain explicit permission
 * before doing so" (https://developer.apple.com/app-store/review/guidelines/#data-use-and-sharing, 5.1.2(i)). The same
 * companies and details as apps/site/src/lib/security.ts `recipients`.
 */
export const AI_SHARING =
  'To read what companies answer and to fill in their forms, your agent uses AI models run by outside companies, reached through OpenRouter. They get the replies, the pages the agent opens, and what is typed into a form or a search: the name, the place, the emails chosen for letters, the Sepia mailbox, and a birth year or date where a site requires one.'
export const AGREE_TO_SHARE = 'I agree that these details go to data brokers, people-search sites and those AI companies for this work.'
