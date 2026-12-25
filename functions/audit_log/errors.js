'use strict';

const httpError = (status, message, headers = {}) => Object.assign(new Error(message), { status, headers });

module.exports = { httpError };
