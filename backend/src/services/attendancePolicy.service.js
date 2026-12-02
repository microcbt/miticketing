export const VerificationMethod = Object.freeze({
  GPS: 'gps',
  GPS_CHECKOUT: 'gps_checkout',
  QR: 'qr',
  PEER: 'peer',
  ORGANIZER: 'organizer',
});

export function verificationQualifies(required, validSet, { organizerRejected = false } = {}) {
  if (organizerRejected) {
    return false;
  }
  const valid = validSet instanceof Set ? validSet : new Set(validSet || []);
  if (valid.has(VerificationMethod.ORGANIZER)) {
    return true;
  }
  for (const method of required || []) {
    if (!valid.has(method)) {
      return false;
    }
  }
  return true;
}

export default {
  VerificationMethod,
  verificationQualifies,
};
