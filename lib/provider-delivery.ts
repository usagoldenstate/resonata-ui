import type { ProviderDeliveryStatus } from "./api"

// What the email or text provider reported after a message was sent. Nothing
// reported (null, or an older backend) is not a problem, and neither is a
// report on a message that is not in the sent state.

export function linkDeliveryProblem(link: {
  channel: "email" | "sms"
  delivery_status: string
  provider_delivery_status?: ProviderDeliveryStatus | null
}): string | null {
  if (link.delivery_status !== "sent") return null
  if (link.provider_delivery_status === "undelivered") {
    return link.channel === "sms" ? "not received" : "bounced"
  }
  return link.provider_delivery_status === "complained" ? "marked as spam" : null
}

export function inquiryEmailProblem(row: {
  email_status: string
  sent_to: string | null
  sent_cc?: string | null
  provider_delivery_status?: ProviderDeliveryStatus | null
}): { label: string; reason: string } | null {
  if (row.email_status !== "sent") return null
  if (row.provider_delivery_status === "complained") {
    return {
      label: "Marked as spam",
      reason:
        "The email to your sales team was marked as spam, so later ones may not arrive. Ask the recipient to mark it as not spam, and follow up from here.",
    }
  }
  if (row.provider_delivery_status !== "undelivered") return null
  const addresses = [row.sent_to, row.sent_cc].flatMap((list) => list?.split(",") ?? []).filter((a) => a.trim())
  return {
    label: "Email bounced",
    reason: `The email to your sales team was sent, but ${
      addresses.length > 1 ? "at least one address refused it" : "the address refused it"
    }. Check the recipient email address in Agent Configuration → Sales, and follow up from here.`,
  }
}
