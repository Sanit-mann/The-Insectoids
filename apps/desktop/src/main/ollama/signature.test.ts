import { describe, expect, it } from 'vitest';
import { type RunPowerShell, checkSignature, judgeSignature } from './signature';

/** What Get-AuthenticodeSignature reported for Ollama 0.40.19's ollama.exe on the development PC (2026-12-01). */
const REAL_SUBJECT =
  'CN=Ollama Inc., O=Ollama Inc., L=Toronto, S=Ontario, C=CA, SERIALNUMBER=2713355, OID.2.5.4.15=Private Organization, OID.1.3.6.1.4.1.311.60.2.1.2=Ontario, OID.1.3.6.1.4.1.311.60.2.1.3=CA';

describe('judgeSignature', () => {
  it('accepts a valid signature from Ollama Inc.', () => {
    expect(judgeSignature(`Valid|${REAL_SUBJECT}\r\n`)).toEqual({ ok: true, why: null });
  });

  it('refuses unsigned files, invalid signatures and other signers, in words', () => {
    expect(judgeSignature('NotSigned|')).toMatchObject({ ok: false, why: expect.stringMatching(/isn't signed/) });
    expect(judgeSignature(`HashMismatch|${REAL_SUBJECT}`)).toMatchObject({ ok: false, why: expect.stringMatching(/isn't valid \(HashMismatch\)/) });
    expect(judgeSignature('Valid|CN=Someone Else, O=Someone Else')).toMatchObject({ ok: false, why: expect.stringMatching(/signed by "Someone Else"/) });
    // A signer that only borrows the name in another field is not Ollama Inc.
    expect(judgeSignature('Valid|CN=Evil, O=Ollama Inc.').ok).toBe(false);
    expect(judgeSignature('').ok).toBe(false);
  });
});

describe('checkSignature', () => {
  it('passes the path only through the environment, never inside the script', async () => {
    let seen: { script: string; file: string | undefined } | null = null;
    const run: RunPowerShell = async (script, env) => {
      seen = { script, file: env['INSECTOIDS_SIGNED_FILE'] };
      return `Valid|${REAL_SUBJECT}`;
    };
    const file = "C:\\Users\\a'; Remove-Item -Recurse C:\\ ;'\\ollama.exe";
    expect(await checkSignature(file, run, {})).toEqual({ ok: true, why: null });
    expect(seen!.file).toBe(file);
    expect(seen!.script).not.toContain('Remove-Item');
    expect(seen!.script).toContain('$env:INSECTOIDS_SIGNED_FILE');
  });

  it('fails closed when the check cannot run', async () => {
    const res = await checkSignature('x.exe', async () => {
      throw new Error('powershell.exe was not found');
    }, {});
    expect(res.ok).toBe(false);
    expect(res.why).toMatch(/couldn't check Ollama's signature/);
  });
});
