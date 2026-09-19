# Web Implementation Conventions

- Appearance is `light`, `dark`, or `system`, independent from session and persisted in `localStorage`.
- Internationalization is optional for the current scope. If adopted, `es-AR` is the default and `en` is supported through semantic translation keys; browser preferences select the initial locale and an explicit choice persists in `localStorage`. User-generated content is not translated.
- Keep the main sidebar reachable by keyboard, with visible focus, accessible names, sufficient contrast, and responsive behavior from 320 px without horizontal overflow.
- Forms retain values after recoverable errors, validate near inputs, prevent duplicate submit requests, and apply only the input limits published by the approved backend contract. Client validation improves feedback; the backend repeats every security-relevant validation.
- Every remote screen defines loading, empty, error, partial-content, and retry states.
- Client tests maintain at least 60% coverage before a checkpoint; a higher repository threshold remains valid when configured.
