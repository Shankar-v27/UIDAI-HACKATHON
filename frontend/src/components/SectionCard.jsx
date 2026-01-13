import React from 'react'
import { Card, CardContent, Stack, Typography } from '@mui/material'

export default function SectionCard({ title, subtitle, right, children }) {
  return (
    <Card variant="outlined">
      <CardContent>
        <Stack direction={{ xs: 'column', md: 'row' }} alignItems={{ md: 'center' }} justifyContent="space-between" spacing={1.5}>
          <Stack spacing={0.5}>
            <Typography variant="h6" sx={{ fontWeight: 700 }}>
              {title}
            </Typography>
            {subtitle ? (
              <Typography variant="body2" color="text.secondary">
                {subtitle}
              </Typography>
            ) : null}
          </Stack>
          {right ? <div>{right}</div> : null}
        </Stack>
        <div style={{ marginTop: 12 }}>{children}</div>
      </CardContent>
    </Card>
  )
}
