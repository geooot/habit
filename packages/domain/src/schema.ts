import { z } from 'zod'

// The PWA's content security policy disallows dynamic code generation.
// Skip the optional JIT feature probe before constructing any schemas.
if (typeof window !== 'undefined') z.config({ jitless: true })

export { z }
