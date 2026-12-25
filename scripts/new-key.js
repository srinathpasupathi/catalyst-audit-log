'use strict';
// Prints a random key and its SHA-256 hash. The hash goes into catalyst-config.json,
// the key goes to the app that writes or to the person who reads.
const crypto = require('node:crypto');

const key = crypto.randomBytes(32).toString('hex');
console.log(`key:  ${key}`);
console.log(`hash: ${crypto.createHash('sha256').update(key).digest('hex')}`);
