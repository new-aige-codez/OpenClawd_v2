import { encrypt, decrypt } from './src/crypto/aes.ts';
const secret = 'test-secret-32-chars-minimum!!!';
const plaintext = JSON.stringify({ memories: ['hello world'], since: new Date().toISOString() });
const enc = encrypt(plaintext, secret);
console.log('Encrypted:', JSON.stringify(enc));
const dec = decrypt(enc, secret);
console.log('Decrypted:', dec);
console.log('Match:', dec === plaintext ? 'PASS' : 'FAIL');
