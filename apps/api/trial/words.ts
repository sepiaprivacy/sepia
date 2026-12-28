/** Is this a sentence for a person: no ids of ours, no machine words, no address? */
export const isPublishedNote = (s: string): boolean => !/\b[FLD]\d+\b|[a-z]_[a-z]|[{}<>]|https?:/.test(s) && /[.!?]$/.test(s)
