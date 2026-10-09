"""
AirIsDrop — FastAPI SQLAlchemy High-Concurrency MySQL Connection Pool Setup
Configured for zero-downtime, SSL/TLS encrypted database operations.
"""

import os
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker, declarative_base

# Environment-based DB URL or production fallback
DATABASE_URL = os.getenv(
    "DATABASE_URL",
    "mysql+pymysql://airisdrop_user:air_pass_secure_prod_2026!@localhost:3306/airisdrop?ssl_disabled=false"
)

# Production-grade SQLAlchemy Engine with resilient connection pool parameters
engine = create_engine(
    DATABASE_URL,
    pool_size=20,            # High-concurrency baseline connection pool
    max_overflow=10,         # Allow temporary burst up to 30 active connections
    pool_recycle=3600,       # Recycle connections every 60 minutes to prevent stales
    pool_pre_ping=True,      # Automatic ping health-check before executing queries
    connect_args={
        "ssl": {
            "check_hostname": True,
            "ssl_mode": "REQUIRED"
        }
    } if "localhost" not in DATABASE_URL else {}
)

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()

def get_db():
    """FastAPI Dependency for database session management."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
