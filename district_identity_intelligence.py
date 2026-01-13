import logging
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Tuple
from functools import lru_cache

import numpy as np
import pandas as pd


LOGGER = logging.getLogger(__name__)


KEY_COLS = ["state", "district", "year"]


@dataclass(frozen=True)
class ScoreConfig:
    inclusion_risk_weights: Dict[str, float]
    adqcs_weights: Dict[str, float]

    def __post_init__(self):
        """Validate weights sum to 1.0 or close"""
        for name, weights in [("inclusion_risk_weights", self.inclusion_risk_weights), 
                               ("adqcs_weights", self.adqcs_weights)]:
            total = sum(weights.values())
            if not np.isclose(total, 1.0):
                LOGGER.warning(f"{name} sum to {total:.3f}, not 1.0")


DEFAULT_CONFIG = ScoreConfig(
    inclusion_risk_weights={
        "enrolment_dropoff": 0.25,
        "update_participation_dropoff": 0.25,
        "biometric_ageing_risk": 0.20,
        "migration_volatility_proxy": 0.15,
        "gender_participation_gap": 0.15,
    },
    adqcs_weights={
        "demographic_correction_intensity": 0.25,
        "biometric_revalidation_pressure": 0.25,
        "update_churn": 0.25,
        "temporal_irregularity": 0.25,
    },
)


def _safe_div(numer: pd.Series, denom: pd.Series, eps: float = 1e-9) -> pd.Series:
    """Safe division with epsilon to prevent division by zero"""
    result = numer.astype(float) / (denom.astype(float) + eps)
    return result.replace([np.inf, -np.inf], np.nan)


@lru_cache(maxsize=128)
def _get_canonical_name(value: str) -> str:
    """Cached canonicalization for performance"""
    aliases = {
        "pondicherry": "Puducherry",
        "tamilnadu": "Tamil Nadu",
        "delhincr": "Delhi NCR",
    }
    key = value.lower().replace(" ", "")
    return aliases.get(key, value.title())


def _canonicalize_admin_name(value: object) -> str:
    """Standardize administrative names with proper title casing"""
    if value is None or (isinstance(value, float) and np.isnan(value)):
        return ""

    s = str(value).strip()
    if not s:
        return ""

    s = " ".join(s.split())
    return _get_canonical_name(s)


def _standardize_columns(df: pd.DataFrame) -> pd.DataFrame:
    """Standardize column names and administrative names"""
    df = df.copy()
    df.columns = [c.strip().lower().replace(" ", "_") for c in df.columns]

    for c in ["state", "district"]:
        if c in df.columns:
            df[c] = df[c].map(_canonicalize_admin_name)

    if "date" in df.columns:
        df["date"] = pd.to_datetime(df["date"], errors="coerce", dayfirst=True)
        df["year"] = df["date"].dt.year
        # Add month and quarter for enhanced temporal analysis
        df["month"] = df["date"].dt.month
        df["quarter"] = df["date"].dt.quarter

    return df


def _load_csvs_recursive(folder: Path) -> pd.DataFrame:
    """Load and concatenate all CSV files in folder recursively"""
    csv_paths = sorted(folder.rglob("*.csv"))
    if not csv_paths:
        raise FileNotFoundError(f"No CSV files found under: {folder}")

    frames: List[pd.DataFrame] = []
    for p in csv_paths:
        LOGGER.info("Loading %s (%s)", p.name, p.stat().st_size / 1024 / 1024)
        try:
            chunk = pd.read_csv(p, low_memory=False)
            frames.append(chunk)
        except Exception as e:
            LOGGER.error("Failed to load %s: %s", p, e)
            continue

    if not frames:
        raise ValueError(f"No valid CSV files loaded from {folder}")

    df = pd.concat(frames, ignore_index=True)
    LOGGER.info("Loaded %d rows from %d files", len(df), len(frames))
    return _standardize_columns(df)


def _sum_numeric_by_year(df: pd.DataFrame) -> pd.DataFrame:
    """Aggregate numeric columns by state, district, and year"""
    df = df.copy()
    required = ["state", "district", "year"]
    missing = [c for c in required if c not in df.columns]
    if missing:
        raise ValueError(f"Missing required columns: {missing}")

    # Identify numeric columns (exclude text and date columns)
    exclude_cols = {"date", "state", "district", "pincode", "month", "quarter"}
    numeric_cols = [
        c for c in df.columns 
        if c not in exclude_cols and 
        (pd.api.types.is_numeric_dtype(df[c]) or c == "year")
    ]

    # Coerce to numeric, handling string representations
    for c in numeric_cols:
        if c != "year":
            df[c] = pd.to_numeric(df[c], errors="coerce")

    agg_cols = [c for c in numeric_cols if c != "year"]
    
    # Use sum with min_count to handle all-NaN groups appropriately
    grouped = df.groupby(required, as_index=False)[agg_cols].sum(min_count=1)
    
    LOGGER.info("Aggregated to %d district-year rows", len(grouped))
    return grouped


def _pick_first_existing(df: pd.DataFrame, candidates: Iterable[str]) -> Optional[str]:
    """Return first column name that exists in dataframe"""
    for c in candidates:
        if c in df.columns:
            series = pd.to_numeric(df[c], errors="coerce")
            if series.notna().any():
                return c
    return None


def _column_sum(df: pd.DataFrame, cols: List[str]) -> pd.Series:
    """Sum specified columns, returning NaN if none exist"""
    existing = [c for c in cols if c in df.columns]
    if not existing:
        return pd.Series(np.nan, index=df.index)
    return df[existing].sum(axis=1, min_count=1)


def _compute_temporal_irregularity(demo_raw: pd.DataFrame, bio_raw: pd.DataFrame) -> pd.DataFrame:
    """
    Calculate temporal irregularity using coefficient of variation on monthly updates.
    Higher values indicate more volatile/irregular update patterns.
    """
    def _prep(raw: pd.DataFrame, prefix: str) -> pd.DataFrame:
        if raw.empty or "date" not in raw.columns:
            return pd.DataFrame(columns=KEY_COLS + [f"{prefix}_monthly_total"])

        df = raw.copy()
        numeric_cols = [
            c for c in df.columns 
            if c not in {"date", "state", "district", "pincode", "year", "month", "quarter"}
        ]
        
        for c in numeric_cols:
            df[c] = pd.to_numeric(df[c], errors="coerce")
        
        df["month_period"] = df["date"].dt.to_period("M").dt.to_timestamp()
        df[f"{prefix}_total"] = df[numeric_cols].sum(axis=1, min_count=1)

        monthly = (
            df.groupby(["state", "district", "year", "month_period"], as_index=False)
            [f"{prefix}_total"]
            .sum(min_count=1)
            .rename(columns={f"{prefix}_total": f"{prefix}_monthly_total"})
        )
        return monthly

    demo_m = _prep(demo_raw, "demo")
    bio_m = _prep(bio_raw, "bio")

    if demo_m.empty and bio_m.empty:
        return pd.DataFrame(columns=KEY_COLS + ["temporal_irregularity"])

    # Merge and combine update streams
    monthly = pd.merge(
        demo_m,
        bio_m,
        on=["state", "district", "year", "month_period"],
        how="outer",
    )
    
    for c in ["demo_monthly_total", "bio_monthly_total"]:
        if c in monthly.columns:
            monthly[c] = pd.to_numeric(monthly[c], errors="coerce").fillna(0.0)

    monthly["monthly_updates_total"] = monthly[
        [c for c in ["demo_monthly_total", "bio_monthly_total"] if c in monthly.columns]
    ].sum(axis=1)

    # Calculate coefficient of variation (std/mean) per district-year
    stats = (
        monthly.groupby(KEY_COLS, as_index=False)["monthly_updates_total"]
        .agg(monthly_mean="mean", monthly_std="std", monthly_count="count")
        .assign(temporal_irregularity=lambda d: _safe_div(d["monthly_std"], d["monthly_mean"]))
    )
    
    # Filter out cases with too few months for reliable CV
    stats.loc[stats["monthly_count"] < 3, "temporal_irregularity"] = np.nan
    
    return stats[KEY_COLS + ["temporal_irregularity"]]


def _minmax_normalize(series: pd.Series) -> pd.Series:
    """Min-max normalization to [0, 1] range"""
    s = series.astype(float).replace([np.inf, -np.inf], np.nan)
    valid_values = s.dropna().values
    
    if valid_values.size == 0:
        return pd.Series(np.nan, index=s.index)

    vmin, vmax = float(np.min(valid_values)), float(np.max(valid_values))

    if np.isclose(vmin, vmax):
        return pd.Series(0.5, index=s.index)  # All equal -> middle value

    normalized = (s - vmin) / (vmax - vmin)
    return normalized.clip(lower=0.0, upper=1.0)


def _weighted_score(
    df: pd.DataFrame,
    indicator_cols: List[str],
    weights: Dict[str, float],
    higher_is_worse: bool,
) -> Tuple[pd.Series, pd.DataFrame]:
    """
    Calculate weighted score from indicators with dynamic weight normalization.
    
    Returns:
        - final 0-100 score
        - per-indicator contributions DataFrame for attribution
    """
    present = [c for c in indicator_cols if c in df.columns]
    if not present:
        score = pd.Series(0.0, index=df.index)
        contrib = pd.DataFrame(index=df.index)
        return score, contrib

    # Normalize each indicator to [0, 1]
    norm_cols = []
    for c in present:
        nc = f"{c}__norm"
        df[nc] = _minmax_normalize(df[c])
        norm_cols.append(nc)

    # Invert if lower values are better (e.g., for quality scores)
    used = df[norm_cols].copy()
    if not higher_is_worse:
        used = 1.0 - used

    # Vectorized weighted mean with dynamic renormalization for missing values
    w = np.array([weights.get(c.replace("__norm", ""), 0.0) for c in norm_cols], dtype=float)
    w = np.clip(w, 0.0, None)

    used_values = used.values.astype(float)
    is_finite = np.isfinite(used_values)

    weight_matrix = np.tile(w, (len(df), 1))
    weight_matrix = np.where(is_finite, weight_matrix, 0.0)

    weight_sum = weight_matrix.sum(axis=1)
    weighted_sum = (np.where(is_finite, used_values, 0.0) * weight_matrix).sum(axis=1)

    score_0_1 = np.zeros(len(df), dtype=float)
    np.divide(weighted_sum, weight_sum, out=score_0_1, where=weight_sum > 0)
    score = pd.Series(100.0 * score_0_1, index=df.index)

    # Calculate individual contributions
    contrib = pd.DataFrame(index=df.index)
    for i, nc in enumerate(norm_cols):
        base = nc.replace("__norm", "")
        contrib[base] = np.where(
            weight_sum > 0,
            (used_values[:, i] * weight_matrix[:, i]) / weight_sum,
            0.0
        )

    return score, contrib


def _risk_level(score: pd.Series) -> pd.Series:
    """Categorize risk scores into Low/Medium/High"""
    return pd.cut(
        score,
        bins=[-np.inf, 33.0, 66.0, np.inf],
        labels=["Low", "Medium", "High"],
    ).astype(str)


def _quality_level(score: pd.Series) -> pd.Series:
    """Categorize quality scores into Low/Moderate/High"""
    return pd.cut(
        score,
        bins=[-np.inf, 34.0, 67.0, np.inf],
        labels=["Low", "Moderate", "High"],
    ).astype(str)


def _risk_trajectory_from_scores(df: pd.DataFrame) -> pd.Series:
    """Classify risk trajectory as Improving/Stable/Worsening based on year-over-year changes"""
    df = df.sort_values(["state", "district", "year"]).copy()
    s = pd.to_numeric(df["inclusion_risk_score"], errors="coerce")
    prev = s.groupby([df["state"], df["district"]]).shift(1)
    delta = s - prev

    threshold = 5.0
    label = np.where(
        delta > threshold, 
        "Worsening", 
        np.where(delta < -threshold, "Improving", "Stable")
    )
    label = pd.Series(label, index=df.index)
    
    # First year per district has no comparison
    label[prev.isna()] = "Stable"
    return label


def _forward_risk_flag(df: pd.DataFrame) -> pd.Series:
    """
    Generate forward-looking risk flags based on consecutive-year patterns.
    Uses interpretable rules without ML.
    """
    df = df.sort_values(["state", "district", "year"]).copy()
    g = [df["state"], df["district"]]

    # Extract relevant metrics
    ed = pd.to_numeric(df.get("enrolment_dropoff", pd.Series(dtype=float)), errors="coerce")
    upd = pd.to_numeric(df.get("update_participation_dropoff", pd.Series(dtype=float)), errors="coerce")
    bar = pd.to_numeric(df.get("biometric_ageing_risk", pd.Series(dtype=float)), errors="coerce")
    score = pd.to_numeric(df.get("inclusion_risk_score", pd.Series(dtype=float)), errors="coerce")

    # Previous year values
    ed_prev = ed.groupby(g).shift(1)
    upd_prev = upd.groupby(g).shift(1)
    score_prev = score.groupby(g).shift(1)

    # Define escalation conditions
    enrol_worsening = (ed.notna() & ed_prev.notna() & (ed > (ed_prev + 0.05)) & (ed > 0.10))
    upd_worsening = (upd.notna() & upd_prev.notna() & (upd > (upd_prev + 0.05)) & (upd > 0.20))
    bio_high = bar.notna() & (bar > 0.60)

    # Define improvement conditions
    score_improving = score.notna() & score_prev.notna() & ((score - score_prev) < -5.0)
    dropoffs_easing = (
        (ed.notna() & ed_prev.notna() & (ed < ed_prev - 0.03))
        | (upd.notna() & upd_prev.notna() & (upd < upd_prev - 0.03))
    )

    escalate = (enrol_worsening | upd_worsening) & (bio_high | upd_worsening)
    improving = score_improving & dropoffs_easing

    out = np.where(
        escalate, 
        "Likely to escalate next cycle", 
        np.where(improving, "Improving", "Stable – monitor")
    )
    out = pd.Series(out, index=df.index)

    # First year has no baseline
    first_mask = score_prev.isna() & ed_prev.isna() & upd_prev.isna()
    out[first_mask] = "Stable – monitor"
    
    return out


def _top_drivers(contrib: pd.DataFrame, top_n: int = 2) -> pd.Series:
    """Extract top N contributing factors without percentages"""
    if contrib.empty:
        return pd.Series("", index=contrib.index)

    def _fmt_row(row: pd.Series) -> str:
        items = row.sort_values(ascending=False).head(top_n)
        items = items[items > 0]
        return "; ".join(items.index.tolist())

    return contrib.apply(_fmt_row, axis=1)


def _top_drivers_with_pct(contrib: pd.DataFrame, top_n: int = 2) -> pd.Series:
    """Extract top N contributing factors with percentage attribution"""
    if contrib.empty:
        return pd.Series("", index=contrib.index)

    def _fmt_row(row: pd.Series) -> str:
        items = row.sort_values(ascending=False).head(top_n)
        items = items[items > 0]
        parts = [f"{k} ({int(round(100.0 * v))}%)" for k, v in items.items()]
        return "; ".join(parts)

    return contrib.apply(_fmt_row, axis=1)


def _risk_driver_coverage_note(risk_indicators: List[str], merged: pd.DataFrame) -> str:
    """Generate explanatory note about available risk indicators"""
    present_cols = set(merged.columns)

    # Check which indicators have actual non-NaN data
    effective_available = []
    for c in risk_indicators:
        if c in present_cols:
            series = pd.to_numeric(merged[c], errors="coerce")
            if series.notna().any():
                effective_available.append(c)

    unavailable = [c for c in risk_indicators if c not in effective_available]

    notes = ["Top drivers selected from available risk dimensions (rule-based)."]
    if effective_available:
        notes.append(f"Available: {', '.join(effective_available)}.")
    if unavailable:
        notes.append(f"Not computable: {', '.join(unavailable)}.")
    
    return " ".join(notes)


def _recommendations(
    top_drivers: pd.Series, 
    risk_level: pd.Series, 
    quality_level: pd.Series
) -> pd.Series:
    """Generate actionable policy recommendations based on risk drivers and levels"""
    recs = []
    
    for drivers, r_lvl, q_lvl in zip(
        top_drivers.fillna(""), 
        risk_level.fillna(""), 
        quality_level.fillna("")
    ):
        dset = {d.strip() for d in drivers.split(";") if d.strip()}
        lines = []

        # Risk-level recommendations
        if r_lvl == "High":
            lines.append(
                "PRIORITY: Deploy early-warning follow-up with district officials "
                "to investigate enrolment–update dynamics."
            )
        elif r_lvl == "Medium":
            lines.append("Maintain monitoring with quarterly review of update metrics.")

        # Driver-specific recommendations
        if "enrolment_dropoff" in dset:
            lines.append(
                "Deploy mobile enrolment camps in underperforming blocks; "
                "audit enrolment center accessibility and documentation processes."
            )
        
        if "update_participation_dropoff" in dset:
            lines.append(
                "Increase update participation through targeted SMS/IVR campaigns; "
                "co-locate update services with welfare distribution points."
            )
        
        if "biometric_ageing_risk" in dset:
            lines.append(
                "Schedule periodic biometric revalidation drives for adults; "
                "increase operator capacity at high-footfall centers."
            )
        
        if "migration_volatility_proxy" in dset:
            lines.append(
                "CAUTION: Address breakdown unavailable; monitor update volatility "
                "and cross-reference with local migration patterns."
            )
        
        if "gender_participation_gap" in dset:
            lines.append(
                "CAUTION: Gender breakdown unavailable; investigate potential "
                "gender-based access barriers through qualitative surveys."
            )

        # Quality-level recommendations
        if q_lvl == "Low":
            lines.append(
                "DATA QUALITY INTERVENTION: Audit anomalous spikes, "
                "strengthen deduplication, enhance operator training."
            )
        elif q_lvl == "Moderate":
            lines.append(
                "Improve operational consistency: standardize revalidation triggers, "
                "reduce avoidable update churn."
            )

        recs.append(" ".join(lines).strip())

    return pd.Series(recs, index=top_drivers.index)


def build_district_identity_intelligence(
    project_root: Path,
    config: ScoreConfig = DEFAULT_CONFIG,
) -> pd.DataFrame:
    """
    Main orchestration function to build district-level identity intelligence.
    
    Loads enrolment, demographic, and biometric data, computes risk indicators,
    generates scores, and produces policy recommendations.
    """
    LOGGER.info("Starting district identity intelligence build")
    
    # Load raw data
    enrol_folder = project_root / "api_data_aadhar_enrolment"
    demo_folder = project_root / "api_data_aadhar_demographic"
    bio_folder = project_root / "api_data_aadhar_biometric"

    try:
        enrol_raw = _load_csvs_recursive(enrol_folder)
        demo_raw = _load_csvs_recursive(demo_folder)
        bio_raw = _load_csvs_recursive(bio_folder)
    except FileNotFoundError as e:
        LOGGER.error(str(e))
        raise

    # Aggregate to district-year level
    enrol = _sum_numeric_by_year(enrol_raw)
    demo = _sum_numeric_by_year(demo_raw)
    bio = _sum_numeric_by_year(bio_raw)

    # Merge into master table
    merged = enrol.merge(demo, on=KEY_COLS, how="outer", suffixes=("", "_demo"))
    merged = merged.merge(bio, on=KEY_COLS, how="outer", suffixes=("", "_bio"))
    
    LOGGER.info("Merged data shape: %s", merged.shape)

    # -------------------------
    # Inclusion Risk Indicators
    # -------------------------
    merged["enrol_total"] = _column_sum(merged, ["age_0_5", "age_5_17", "age_18_greater"])

    demo_total = _column_sum(merged, [c for c in merged.columns if c.startswith("demo_")])
    bio_total = _column_sum(merged, [c for c in merged.columns if c.startswith("bio_")])
    merged["updates_total"] = pd.to_numeric(demo_total, errors="coerce") + pd.to_numeric(bio_total, errors="coerce")

    # 1) Enrolment drop-off
    merged = merged.sort_values(["state", "district", "year"])
    merged["enrol_total_prev"] = merged.groupby(["state", "district"])["enrol_total"].shift(1)
    merged["enrolment_dropoff"] = (
        _safe_div(merged["enrol_total_prev"] - merged["enrol_total"], merged["enrol_total_prev"])
        .clip(lower=0.0)
    )

    # 2) Update participation drop-off
    merged["update_participation_dropoff"] = (
        (1.0 - _safe_div(merged["updates_total"], merged["enrol_total"]))
        .clip(lower=0.0)
    )

    # 3) Biometric ageing risk
    bio_adult_col = _pick_first_existing(
        merged,
        ["bio_age_18_greater", "bio_age_18_plus", "bio_age_17_", 
         "bio_age_17_plus", "bio_age_17_greater"],
    )
    if bio_adult_col:
        merged["biometric_ageing_risk"] = (
            (1.0 - _safe_div(merged[bio_adult_col], bio_total))
            .clip(lower=0.0, upper=1.0)
        )
    else:
        merged["biometric_ageing_risk"] = np.nan

    # 4) Migration volatility proxy
    address_col = _pick_first_existing(
        merged,
        ["demo_address_update", "demo_address_updates", "address_update", "address_updates"],
    )
    if address_col:
        merged["migration_volatility_proxy"] = _safe_div(merged[address_col], demo_total).clip(lower=0.0)
    else:
        merged["migration_volatility_proxy"] = np.nan

    # 5) Gender participation gap
    male_col = _pick_first_existing(
        merged, 
        ["demo_male", "male", "demo_male_updates", "male_updates"]
    )
    female_col = _pick_first_existing(
        merged, 
        ["demo_female", "female", "demo_female_updates", "female_updates"]
    )
    if male_col and female_col:
        merged["gender_participation_gap"] = (
            (merged[male_col] - merged[female_col]).abs() 
            / (merged[male_col] + merged[female_col] + 1e-9)
        ).clip(lower=0.0, upper=1.0)
    else:
        merged["gender_participation_gap"] = np.nan

    # -------------------------
    # Data Quality Indicators
    # -------------------------
    merged["demographic_correction_intensity"] = _safe_div(demo_total, merged["enrol_total"]).clip(lower=0.0)
    merged["biometric_revalidation_pressure"] = _safe_div(bio_total, merged["enrol_total"]).clip(lower=0.0)

    merged["updates_total_prev"] = merged.groupby(["state", "district"])["updates_total"].shift(1)
    merged["update_churn"] = _safe_div(
        (merged["updates_total"] - merged["updates_total_prev"]).abs(),
        merged["updates_total_prev"]
    ).clip(lower=0.0)

    # Temporal irregularity
    irregularity = _compute_temporal_irregularity(demo_raw, bio_raw)
    merged = merged.merge(irregularity, on=KEY_COLS, how="left")

    # -------------------------
    # Compute Scores
    # -------------------------
    risk_indicators = list(config.inclusion_risk_weights.keys())
    quality_indicators = list(config.adqcs_weights.keys())

    merged["inclusion_risk_score"], risk_contrib = _weighted_score(
        merged,
        indicator_cols=risk_indicators,
        weights=config.inclusion_risk_weights,
        higher_is_worse=True,
    )

    merged["adqcs"], quality_contrib = _weighted_score(
        merged,
        indicator_cols=quality_indicators,
        weights=config.adqcs_weights,
        higher_is_worse=False,
    )

    # -------------------------
    # Generate Interpretations
    # -------------------------
    merged["risk_level"] = _risk_level(merged["inclusion_risk_score"])
    merged["data_quality_level"] = _quality_level(merged["adqcs"])
    merged["top_risk_drivers_raw"] = _top_drivers(risk_contrib, top_n=2)
    merged["top_risk_drivers"] = _top_drivers_with_pct(risk_contrib, top_n=2)
    merged["risk_driver_coverage_note"] = _risk_driver_coverage_note(risk_indicators, merged)
    merged["risk_trajectory"] = _risk_trajectory_from_scores(merged)
    merged["forward_risk_flag"] = _forward_risk_flag(merged)

    # Coverage metadata
    coverage_parts = []
    if {"age_0_5", "age_5_17", "age_18_greater"}.issubset(merged.columns):
        coverage_parts.append("enrolment")
    if any(c.startswith("demo_") for c in merged.columns):
        coverage_parts.append("demographic updates")
    if any(c.startswith("bio_") for c in merged.columns):
        coverage_parts.append("biometric updates")

    limitations = ["gender/address breakdown not available", "no scheme/subsidy dimension"]
    merged["indicator_coverage"] = (
        f"Coverage: {' + '.join(coverage_parts)} ({'; '.join(limitations)})"
    )

    merged["policy_recommendations"] = _recommendations(
        merged["top_risk_drivers_raw"],
        merged["risk_level"],
        merged["data_quality_level"],
    )

    # -------------------------
    # Output Selection & Formatting
    # -------------------------
    out = merged[[
        "state", "district", "year",
        "inclusion_risk_score", "risk_level", "risk_trajectory", "forward_risk_flag",
        "top_risk_drivers", "risk_driver_coverage_note",
        "adqcs", "data_quality_level",
        "indicator_coverage", "policy_recommendations",
    ]].copy()

    out = out.rename(columns={
        "state": "State",
        "district": "District",
        "year": "Year",
        "inclusion_risk_score": "Inclusion Risk Score",
        "risk_level": "Risk Level",
        "risk_trajectory": "Risk Trajectory",
        "forward_risk_flag": "Forward Risk Flag",
        "top_risk_drivers": "Top Risk Drivers",
        "risk_driver_coverage_note": "Risk Driver Coverage Note",
        "adqcs": "Aadhaar Data Quality Confidence Score",
        "data_quality_level": "Data Quality Level",
        "indicator_coverage": "Indicator Coverage",
        "policy_recommendations": "Policy Recommendations",
    })

    # Round for readability
    out["Inclusion Risk Score"] = out["Inclusion Risk Score"].round(2)
    out["Aadhaar Data Quality Confidence Score"] = out["Aadhaar Data Quality Confidence Score"].round(2)

    LOGGER.info(
        "Completed intelligence build: %d district-year records generated",
        len(out)
    )

    return out
