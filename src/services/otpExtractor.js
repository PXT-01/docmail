/**
 * Strip HTML tags to plain text for OTP extraction and preview generation.
 */
export function stripHtml(html) {
  if (!html) return '';
  return String(html)
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

const CONTEXT_PATTERNS = [
  /(?:verification|verify|security|confirmation|login|sign[- ]?in|auth|one[- ]?time|otp|passcode|pin|mã\s*(?:xác\s*(?:nhận|minh|thực)|bảo\s*mật|otp|đăng\s*nhập))[^0-9A-Za-z]{0,30}(?:is|là|:|-|\s){0,10}\b([0-9]{4,8})\b/gi,
  /\b([0-9]{4,8})\b[^0-9A-Za-z]{0,25}(?:is your|là mã|verification|security|confirmation|otp|passcode)/gi,
  /(?:code|mã)[^0-9]{0,20}\b([0-9]{4,8})\b/gi,
];

/**
 * Extract likely OTP / verification codes from email subject & body text.
 */
export function extractOtpCodes(subject = '', text = '', html = '') {
  const combined = `${subject}\n${text || stripHtml(html)}`.slice(0, 12000);
  const found = new Set();

  for (const regex of CONTEXT_PATTERNS) {
    regex.lastIndex = 0;
    let match;
    while ((match = regex.exec(combined)) !== null) {
      const candidate = match[1];
      if (!candidate) continue;
      // Avoid common 4-digit years like 2024..2035 unless 6+ digits
      if (candidate.length === 4 && Number(candidate) >= 1990 && Number(candidate) <= 2039) {
        continue;
      }
      found.add(candidate);
      if (found.size >= 5) break;
    }
    if (found.size >= 5) break;
  }

  return Array.from(found);
}
