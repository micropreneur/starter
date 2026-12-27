import { Button } from '@micropreneur/ui/components/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@micropreneur/ui/components/card'
import { Field, FieldGroup, FieldLabel } from '@micropreneur/ui/components/field'
import { Input } from '@micropreneur/ui/components/input'
import { cn } from '@micropreneur/ui/lib/utils'
import type { ComponentProps, ReactNode } from 'react'

export interface AuthCardProps extends ComponentProps<'form'> {
  description?: ReactNode
  footer?: ReactNode
  forgotPasswordHref?: string
  heading?: ReactNode
  socialAction?: ReactNode
  submitLabel?: ReactNode
}

export function AuthCard({
  className,
  description = 'Enter your credentials to continue.',
  footer,
  forgotPasswordHref,
  heading = 'Welcome back',
  socialAction,
  submitLabel = 'Sign in',
  ...props
}: AuthCardProps) {
  return (
    <Card className="mx-auto w-full max-w-sm" data-slot="auth-card">
      <CardHeader>
        <CardTitle>{heading}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className={cn('flex flex-col gap-4', className)}
          {...props}
          // Never GET, which puts the password in the address. React sets it for function actions.
          method={typeof props.action === 'function' ? undefined : 'post'}
        >
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="auth-email">Email</FieldLabel>
              <Input
                autoComplete="email"
                id="auth-email"
                name="email"
                placeholder="you@example.com"
                required
                type="email"
              />
            </Field>
            <Field>
              <div className="flex items-center justify-between gap-3">
                <FieldLabel htmlFor="auth-password">Password</FieldLabel>
                {forgotPasswordHref != null && (
                  <a
                    className="text-xs text-primary underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                    href={forgotPasswordHref}
                  >
                    Forgot password?
                  </a>
                )}
              </div>
              <Input
                autoComplete="current-password"
                id="auth-password"
                name="password"
                required
                type="password"
              />
            </Field>
          </FieldGroup>
          <Button className="w-full" type="submit">
            {submitLabel}
          </Button>
          {socialAction}
        </form>
      </CardContent>
      {footer != null && <CardFooter className="justify-center">{footer}</CardFooter>}
    </Card>
  )
}
