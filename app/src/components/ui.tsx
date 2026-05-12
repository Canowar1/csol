"use client";

import clsx from "clsx";
import { ReactNode } from "react";

export function Card({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={clsx(
        "rounded-2xl border border-border-secondary/30 bg-bg-secondary/40 p-6",
        className
      )}
    >
      {children}
    </div>
  );
}

export function StatCard({
  label,
  value,
  hint,
  status,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  status?: "success" | "warning" | "error";
}) {
  return (
    <Card className="p-4 sm:p-6">
      <div className="text-[10px] sm:text-xs uppercase tracking-wider text-text-muted">
        {label}
      </div>
      <div
        className={clsx(
          "mt-1.5 sm:mt-2 text-lg sm:text-2xl font-semibold tabular-nums break-all",
          status === "success" && "text-success",
          status === "warning" && "text-warning",
          status === "error" && "text-error"
        )}
      >
        {value}
      </div>
      {hint && (
        <div className="mt-1 text-[11px] sm:text-xs text-text-secondary">
          {hint}
        </div>
      )}
    </Card>
  );
}

export function Button({
  children,
  onClick,
  variant = "primary",
  disabled,
  className,
  type = "button",
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: "primary" | "secondary" | "ghost" | "danger";
  disabled?: boolean;
  className?: string;
  type?: "button" | "submit";
}) {
  const variants = {
    primary: "bg-brand hover:bg-brand-hover text-text-button",
    secondary:
      "bg-bg-tertiary hover:bg-bg-quaternary text-text-primary border border-border-secondary/40",
    ghost: "text-text-secondary hover:text-text-primary hover:bg-bg-tertiary",
    danger: "bg-error hover:opacity-90 text-text-button",
  };
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={clsx(
        "h-10 px-4 rounded-lg font-medium text-sm transition-all",
        "disabled:opacity-40 disabled:cursor-not-allowed",
        variants[variant],
        className
      )}
    >
      {children}
    </button>
  );
}

export function Input({
  value,
  onChange,
  placeholder,
  suffix,
  type = "text",
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  suffix?: ReactNode;
  type?: "text" | "number";
}) {
  return (
    <div className="relative flex items-center">
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={clsx(
          "w-full h-12 px-4 rounded-lg bg-bg-tertiary",
          "border border-border-secondary/40 focus:border-brand outline-none",
          "text-text-primary placeholder:text-text-muted",
          "font-mono tabular-nums",
          suffix && "pr-16"
        )}
      />
      {suffix && (
        <div className="absolute right-4 text-sm text-text-secondary font-medium">
          {suffix}
        </div>
      )}
    </div>
  );
}

export function Pill({
  children,
  status,
}: {
  children: ReactNode;
  status?: "brand" | "success" | "warning" | "error";
}) {
  const variants = {
    brand: "bg-brand-soft text-brand",
    success: "bg-success-soft text-success",
    warning: "bg-warning-soft text-warning",
    error: "bg-error-soft text-error",
  };
  return (
    <span
      className={clsx(
        "inline-flex items-center px-2.5 py-1 rounded-md text-xs font-medium",
        variants[status ?? "brand"]
      )}
    >
      {children}
    </span>
  );
}
