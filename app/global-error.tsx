"use client"

// The last resort: replaces the root layout, so it can't use the providers, the
// fonts or the stylesheet that the layout brings in.

export default function GlobalError({ reset }: { error: Error; reset: () => void }) {
  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontFamily: "system-ui, sans-serif",
          background: "#faf9f7",
          color: "#1f1d1a",
        }}
      >
        <title>Resonata</title>
        <main role="alert" style={{ maxWidth: 380, padding: 32, textAlign: "center" }}>
          <img src="/brand/resonata-wordmark.png" alt="Resonata" width={176} />
          <h1 style={{ fontSize: 18, margin: "32px 0 8px" }}>Something went wrong</h1>
          <p style={{ fontSize: 14, lineHeight: 1.5, margin: "0 0 20px" }}>
            Please try again. If it keeps happening, contact Resonata.
          </p>
          <button
            type="button"
            onClick={reset}
            style={{
              padding: "8px 16px",
              fontSize: 14,
              border: "1px solid #c9c4bb",
              borderRadius: 10,
              background: "#fff",
              color: "inherit",
              cursor: "pointer",
            }}
          >
            Try again
          </button>
        </main>
      </body>
    </html>
  )
}
