"use client"

// Agent Configuration → Shared: the voice callers hear on every line. The
// choices come from the backend (voice/agent_voices.py), which also owns
// saving through the page's Save button. Samples are our own recordings in
// public/voice-samples, one per voice and language.

import { useEffect, useRef, useState } from "react"
import { AudioLines, Play, Square } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { OptionSelect } from "@/components/ui/option-select"

export type AgentVoiceOption = { id: string; name: string; description: string }

const SAMPLES = [
  { language: "en", label: "English" },
  { language: "es", label: "Spanish" },
] as const

type SampleLanguage = (typeof SAMPLES)[number]["language"]

export function AgentVoiceCard({
  voiceId,
  options,
  onChange,
}: {
  voiceId: string
  options: AgentVoiceOption[]
  onChange: (voiceId: string) => void
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [playing, setPlaying] = useState<SampleLanguage | null>(null)
  const [failed, setFailed] = useState(false)

  const stop = () => {
    audioRef.current?.pause()
    audioRef.current = null
    setPlaying(null)
  }

  // Leaving the tab or switching voice (or hotel) stops the old voice.
  useEffect(() => {
    setFailed(false)
    return stop
  }, [voiceId])

  const toggle = (language: SampleLanguage) => {
    const wasPlaying = playing === language
    stop()
    setFailed(false)
    if (wasPlaying) return
    const audio = new Audio(`/voice-samples/${voiceId}-${language}.mp3`)
    audioRef.current = audio
    setPlaying(language)
    // A sample that was already replaced must not touch the current one.
    const finish = (error: boolean) => {
      if (audioRef.current !== audio) return
      stop()
      setFailed(error)
    }
    audio.onended = () => finish(false)
    audio.play().catch(() => finish(true))
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <AudioLines className="w-4 h-4 text-primary" />
          Agent Voice
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          The voice callers hear. Every voice speaks English and Spanish. A new
          voice starts with the next call after you save.
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        <div>
          <label
            htmlFor="agent-voice"
            className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wide block mb-1"
          >
            Voice
          </label>
          <OptionSelect
            id="agent-voice"
            value={voiceId}
            onValueChange={onChange}
            options={options.map((voice) => ({
              value: voice.id,
              label: `${voice.name} – ${voice.description}`,
            }))}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          {SAMPLES.map(({ language, label }) => (
            <Button
              key={language}
              type="button"
              variant="outline"
              size="sm"
              onClick={() => toggle(language)}
            >
              {playing === language ? <Square /> : <Play />}
              {playing === language ? `Stop ${label} sample` : `Play ${label} sample`}
            </Button>
          ))}
        </div>
        {failed && (
          <p role="alert" className="text-sm text-destructive">
            The sample could not be played. Try again.
          </p>
        )}
      </CardContent>
    </Card>
  )
}
