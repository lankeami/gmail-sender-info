

## 2026-12-30

- [cff79d8](https://github.com/lankeami/gmail-sender-info/commit/cff79d8f68b8a48fdb3669f0af1d019c5bf718e2) Skip your own message only once its headers confirm you sent it; rendered body text only (#81)
  - confirmedSentByMe(id): a message from your address is skipped by getBannerSenderEl only when its fetched raw headers pass isSentByMeHeaders (a From address alone is spoofable); unconfirmed, failed or inbound-looking messages are still described, and bannerKey rebuilds the banner when the confirmation arrives - extractEmailData reads innerText only (no textContent fallback), so hidden text cannot reach the AI; tests mirror innerText in jsdom instead
- [6260ec0](https://github.com/lankeami/gmail-sender-info/commit/6260ec074d82dd17797f62f12cf7c87e21ecdb9e) Describe the latest other sender; refuse contradicted fallbacks; never analyze another sender's mail; refresh per message (#81)
  - getBannerSenderEl skips your own messages (getAccountEmail), so a thread you replied to last describes the latest other sender (live Gmail showed the strip on your own sent reply with grey pills and Caution) - getMessageId: the single-message fallbacks refuse a container that holds a different sender or excludes the matched sender -> null (Caution) - extractEmailData returns null when the envelope matches no sender (AI then treated as unavailable) and reads the body only from the resolved message - bannerKey(email) = address + resolved message id drives the refresh check - Test DOMs nest the sender header inside its message container, as Gmail does
