"""Each person's mailbox app password lives in the macOS Keychain, never in a file or a chat."""

import subprocess
import sys

SERVICE = 'brokerhub-smtp'


def has_password(person_id):
    return get_password(person_id) is not None


def get_password(person_id):
    if sys.platform != 'darwin':
        return None
    result = subprocess.run(['security', 'find-generic-password', '-s', SERVICE, '-a', person_id, '-w'],
                            capture_output=True, text=True)
    return result.stdout.rstrip('\n') if result.returncode == 0 else None


def prompt_and_store(person_id):
    """`security` reads the password from the terminal itself, so it never appears in our arguments or history."""
    if sys.platform != 'darwin':
        raise SystemExit('Saving mailbox passwords needs macOS Keychain. Set FDB_SMTP_PASS in the environment instead.')
    subprocess.run(['security', 'add-generic-password', '-U', '-s', SERVICE, '-a', person_id, '-l', 'brokerhub mailbox: ' + person_id, '-w'], check=True)


def forget(person_id):
    if sys.platform == 'darwin':
        subprocess.run(['security', 'delete-generic-password', '-s', SERVICE, '-a', person_id], capture_output=True)
