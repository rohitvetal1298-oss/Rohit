# Talk AI Mode — Phase 2

## Included

- ChatGPT Android package launch (`com.openai.chatgpt`) through the existing AmitAI Action Mode bridge.
- Explicit preflight: Action Mode must be enabled and the AmitAI Accessibility service must be connected.
- ChatGPT foreground verification before interacting with its UI.
- Composer discovery using exposed editable accessibility nodes; ambiguous or missing composer fields stop safely.
- Prompt entry followed by a separately identified, accessibility-labelled Send control. The app does not blindly press Enter or tap guessed coordinates.
- Response wait checks for the submitted prompt, answer text, absence of a Stop-generating control, and repeated stable screen digests.
- Full-reply capture attempts by locating the sent prompt, scrolling upward to its start, then traversing downward and stitching accessible text pages.
- Capture is marked complete only when the scroll reaches a confirmed bottom; incomplete captures are not reported as complete.
- Last capture persists locally and is shown in the Talk AI Dashboard.
- Automation session is closed in `finally`, including failure paths.

## Requirements and limitations

- User must install/sign into ChatGPT, open a normal chat, enable AmitAI Action Mode and enable its Android Accessibility service.
- ChatGPT must expose the composer, Send control and response text through Android Accessibility. If the app hides them, this implementation stops with a clear message; it does not bypass app protections.
- The implementation uses accessibility text, not OCR. Secure/hidden/inaccessible content cannot be captured.
- Response completion is a UI heuristic (prompt anchor + answer text + no Stop-generating control + stable screen). UI changes can require selector updates.
- This phase sends one prompt and captures one reply. Multi-turn autonomous planning/execution is Phase 3.
- Opening ChatGPT moves it to the foreground; the Talk AI dashboard is backgrounded while the ChatGPT UI is being controlled. Android may suspend background JS on some devices despite the Action Mode foreground service; real-device verification is required.
- No claim of real-device success until an Android build and on-device ChatGPT test pass.
