# Mobile Implementation Conventions

- Appearance is `light`, `dark`, or `system`, persists independently from session in `AsyncStorage`.
- Internationalization is optional for the current scope. If adopted, `es-AR` is the default and `en` is supported through semantic translation keys; device preferences select the initial locale and an explicit choice persists locally. User-generated content is not translated.
- Respect safe areas, touch targets, screen readers, system text size, contrast, keyboard behavior, and reduced motion.
- The authenticated workspace uses its server rail; Profile retains bottom navigation. Expanded navigation consumes Back before the underlying screen. Detail screens preserve predictable back navigation.
- Ask device permissions only when their feature is initiated; explain denial and provide loading, empty, error, and retry states.
- Forms validate near the input, retain data after a network error, block duplicate submits, and apply only the input limits published by the approved backend contract. Client validation improves feedback; the backend repeats every security-relevant validation.
- Client tests maintain at least 60% coverage before a checkpoint.
