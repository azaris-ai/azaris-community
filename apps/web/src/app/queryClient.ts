import { QueryClient } from '@tanstack/react-query'

/** What the shared screens keep of the server's answers. */
export const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
