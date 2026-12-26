// One switch for every statement about the law on the site and in the app.

/**
 * Has a lawyer signed the law table (packages/core/src/laws.ts), the letter templates and the legal statements in the
 * copy? Not yet. While this is false, the site and the app say so next to every statement about the law. Set it true
 * only in the commit that records the review.
 */
export const COUNSEL_REVIEWED = false

/**
 * Do contracts bind every company that runs a part of the service for us (OpenRouter and the model providers, Postmark,
 * Amazon, RevenueCat, Expo) to protect people's details as our privacy policy does, and to use them for this work only? The
 * App Store wants the policy to say so (guideline 5.1.1(i)). Nobody has checked the contracts yet, so the policy does not
 * say it. Set it true only in the commit that records which contract says it for each of them, with the model providers
 * fixed in OPENROUTER_PROVIDERS and named in MODEL_PROVIDERS.
 */
export const PROCESSORS_BOUND = false as boolean
/** The AI model providers the service may use, by name, as OPENROUTER_PROVIDERS on the server allows them. */
export const MODEL_PROVIDERS: readonly string[] = []
