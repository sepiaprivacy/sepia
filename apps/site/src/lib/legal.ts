// The facts the privacy policy and terms share. Fill these in once and both pages pick them up.
export const legal = {
  /** The legal entity that runs the service, e.g. "Example Labs LLC". Empty: the pages say "Sepia Privacy". */
  entity: '',
  /** Postal address for legal notices. Empty: only the email address is shown. */
  address: '',
  /** e.g. "January 15, 2027". Empty: no date is shown. */
  effective: '',
  email: 'privacy@sepiaprivacy.com',
}

export const operator = legal.entity ? `${legal.entity}, which operates Sepia Privacy` : 'Sepia Privacy'
