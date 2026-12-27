import { router, useLocalSearchParams } from 'expo-router'
import { AuthForm } from '../src/auth/AuthForm'
import { useRedirectIfSignedIn } from '../src/auth/guard'

/** Returning customers: email magic link (or Google). New visitors go to /register. */
export default function SignIn() {
  const params = useLocalSearchParams<{ next?: string }>()
  const redirect = useRedirectIfSignedIn()
  if (redirect) return redirect
  return (
    <AuthForm
      mode="signIn"
      title="Welcome back."
      quiet="Sign in to Sepia."
      lead="We'll email you a link that signs you in. No password to remember."
      next={params.next ?? null}
      onSwitchMode={() => router.replace({ pathname: '/register', params: params.next ? { next: params.next } : {} })}
    />
  )
}
