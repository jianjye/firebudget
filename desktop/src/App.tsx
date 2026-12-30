import { RouterProvider } from '@tanstack/react-router'
import { router } from './router'
import { NativeModeBadge } from './native/NativeModeBadge'

function App() {
  return (
    <>
      <RouterProvider router={router} />
      <NativeModeBadge />
    </>
  )
}

export default App
