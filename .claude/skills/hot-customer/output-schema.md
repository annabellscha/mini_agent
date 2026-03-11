# Output Schema

Return ONLY a valid JSON object. No explanation. No markdown fences.

{
  "meta": {
    "company": string,
    "champion": string | null
  },
  "summary": string,       // 2 sentences max, plain english, why this is hot
  "signals": [             // max 4, most critical first
    { "icon": string, "text": string, "source": "plain" }
  ],
  "actions": [             // max 3
    { "owner": string, "text": string, "urgent": boolean }
  ]
}
