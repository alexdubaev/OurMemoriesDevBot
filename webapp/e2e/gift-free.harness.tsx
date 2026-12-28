import '../src/production.css'
import { createRoot } from 'react-dom/client'
import { FreeWishlist } from '@/features/gifts/FreeWishlist'

createRoot(document.getElementById('root')!).render(<FreeWishlist />)
