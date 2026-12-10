REVOKE UPDATE ON public.billing_accounts FROM app_rw;
GRANT UPDATE (plan_key, stripe_customer_id, stripe_subscription_id, period_ends_at, last_event_created, updated_at)
  ON public.billing_accounts TO app_rw;
