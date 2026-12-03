# Autofill Field Marker (userscript)

Some login forms confuse password managers: Bitwarden says "no fields detected", fills the wrong box, or does nothing.
This userscript lets you point at a field and say "this is the username" (or password, or 2FA code).
The mark is saved per site and re-applied on every visit, so the password manager finds the field from then on.

![Marked fields and the manage panel](docs/panel.png)

## Install
1. Install [Tampermonkey](https://www.tampermonkey.net/) or [Violentmonkey](https://violentmonkey.github.io/) (desktop browsers, Firefox for Android).
2. Open [autofill-field-marker.user.js](https://raw.githubusercontent.com/gigax2/autofill-field-marker/main/autofill-field-marker.user.js) and confirm the install.
   Later versions arrive through the script manager's normal update check.

## Use
Click into the field, then press:

| Keys | Marks the field as |
|---|---|
| Alt+Shift+U | username |
| Alt+Shift+P | password |
| Alt+Shift+O | 2FA / one-time code |
| Alt+Shift+X | (removes the mark) |

Pressing a mark shortcut while no field is focused starts a picker: click the field, Esc cancels.
On phones, use the script manager's menu instead: **Mark username field**, **Mark password field**, **Mark 2FA code field**, then tap the field.
**Manage marked fields** lists the marks for the current site and removes them.

![Picker](docs/picker.png)

Marks work inside iframes and open shadow DOM. Closed shadow DOM can't be reached by any script.

## What a mark changes
| Mark | Changes |
|---|---|
| username | `autocomplete="username"`; `type="text"` if it was search, number or url |
| password | `type="password"`; `autocomplete="current-password"` (Bitwarden skips `new-password`) |
| 2FA | `autocomplete="one-time-code"` |
| all | removes `readonly` and `data-bwignore`; adds an `aria-label` if the field has none; makes small elements drawn over the field (fake placeholders) click-through, because Bitwarden skips a field whose centre is covered |

**Email-first logins on Android.** Firefox for Android only hands a form to autofill apps such as the Bitwarden app when the form contains a password field.
On "enter your email, then continue" pages there is none yet, so the app is never asked.
When you mark a username field in a form without a password field, the script adds an invisible password field with no name.
It is never submitted, and it is removed when you remove the mark.

Removing a mark restores the field's original attributes.

## Privacy
Marks are stored in the script manager's storage for this script: the site's host name and a description of the field (CSS selector, id, name, placeholder).
The script makes no network requests and never reads field values.

## Tests
```
npm install
npx playwright install chromium
npm test
```
`test/run.sh` serves the pages in `test/site` and checks with headless Chromium what Bitwarden's field detection looks at: type, autocomplete, readonly, and whether the field is visible at its centre.

## Changelog
- **1.1.1:** Adds update URLs.
- **1.1.0:** Username-only forms get an invisible password field, so Firefox for Android offers them to autofill apps.
- **1.0.0:** First version.

## License
MIT
