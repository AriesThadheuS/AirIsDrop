#!/usr/bin/env python3
"""
AirIsDrop Comprehensive Deep Analysis (Optimized)
Performs architectural audit across all stack layers without DeepAgents dependency.
Uses langchain + OpenAI GPT-4o for analysis.

Requirements:
- pip install langchain langchain-openai python-dotenv
- OPENAI_API_KEY environment variable set
"""

import os
import json
import sys
from pathlib import Path
from typing import Dict, List, Tuple
from dataclasses import dataclass

try:
    from langchain_openai import ChatOpenAI
    try:
        from langchain.schema import HumanMessage, SystemMessage
    except ImportError:
        from langchain_core.messages import HumanMessage, SystemMessage
except ImportError as e:
    print(f"Error: Missing dependency. Run: pip install langchain-openai\nDetails: {e}")
    sys.exit(1)

# ════════════════════════════════════════════════════════════════════════════
# CONFIGURATION
# ════════════════════════════════════════════════════════════════════════════

PROJECT_PATH = Path(r"D:\AirIsDrop")
API_KEY = os.getenv("OPENAI_API_KEY")

if not API_KEY:
    print("ERROR: OPENAI_API_KEY not set. Set environment variable and retry.")
    sys.exit(1)

# Initialize LLM
llm = ChatOpenAI(
    model="gpt-4o",
    temperature=0,
    api_key=API_KEY,
    timeout=60
)

# ════════════════════════════════════════════════════════════════════════════
# PHASE 1: DIRECTORY & FILE INVENTORY
# ════════════════════════════════════════════════════════════════════════════

@dataclass
class ProjectInventory:
    server_files: List[str]
    public_files: List[str]
    test_files: List[str]
    infrastructure_files: List[str]
    config_files: List[str]
    backend_files: List[str]
    mobile_files: List[str]

def inventory_project() -> ProjectInventory:
    """Map all files in AirIsDrop repository."""
    print("\n[PHASE 1] 📁 Directory & File Inventory...")
    
    inventory = ProjectInventory(
        server_files=[],
        public_files=[],
        test_files=[],
        infrastructure_files=[],
        config_files=[],
        backend_files=[],
        mobile_files=[]
    )
    
    # Scan directories
    if (PROJECT_PATH / "server").exists():
        inventory.server_files = [str(f.relative_to(PROJECT_PATH)) 
                                  for f in (PROJECT_PATH / "server").rglob("*") if f.is_file()]
    
    if (PROJECT_PATH / "public").exists():
        inventory.public_files = [str(f.relative_to(PROJECT_PATH)) 
                                  for f in (PROJECT_PATH / "public").rglob("*") if f.is_file()][:20]  # Limit
    
    if (PROJECT_PATH / "tests").exists() or (PROJECT_PATH / "e2e").exists():
        test_dirs = [d for d in [PROJECT_PATH / "tests", PROJECT_PATH / "e2e"] if d.exists()]
        for d in test_dirs:
            inventory.test_files.extend([str(f.relative_to(PROJECT_PATH)) for f in d.rglob("*") if f.is_file()])
    
    if (PROJECT_PATH / ".github" / "workflows").exists():
        inventory.infrastructure_files = [str(f.relative_to(PROJECT_PATH)) 
                                         for f in (PROJECT_PATH / ".github" / "workflows").rglob("*") if f.is_file()]
    
    # Config files
    for cfg in ["package.json", "pubspec.yaml", "requirements.txt", "dockerfile", "docker-compose.yml", 
                "firebase.json", "tailwind.config.js", "postcss.config.js"]:
        if (PROJECT_PATH / cfg).exists():
            inventory.config_files.append(cfg)
    
    if (PROJECT_PATH / "backend").exists():
        inventory.backend_files = [str(f.relative_to(PROJECT_PATH)) 
                                   for f in (PROJECT_PATH / "backend").rglob("*.py") if f.is_file()][:15]
    
    if (PROJECT_PATH / "lib").exists():
        inventory.mobile_files = [str(f.relative_to(PROJECT_PATH)) 
                                  for f in (PROJECT_PATH / "lib").rglob("*.dart") if f.is_file()][:15]
    
    print(f"  ✓ Server files: {len(inventory.server_files)}")
    print(f"  ✓ Public files: {len(inventory.public_files)}")
    print(f"  ✓ Test files: {len(inventory.test_files)}")
    print(f"  ✓ CI/CD workflows: {len(inventory.infrastructure_files)}")
    print(f"  ✓ Backend (Python): {len(inventory.backend_files)}")
    print(f"  ✓ Mobile (Dart): {len(inventory.mobile_files)}")
    print(f"  ✓ Config files: {inventory.config_files}")
    
    return inventory

# ════════════════════════════════════════════════════════════════════════════
# PHASE 2: READ KEY FILES FOR ANALYSIS
# ════════════════════════════════════════════════════════════════════════════

def read_file_safe(path: Path, max_lines: int = 100) -> str:
    """Safely read file with size limit."""
    try:
        if not path.exists():
            return "[File not found]"
        content = path.read_text(encoding='utf-8', errors='ignore')
        lines = content.split('\n')[:max_lines]
        return '\n'.join(lines)
    except Exception as e:
        return f"[Error reading: {str(e)}]"

def gather_analysis_context() -> Dict[str, str]:
    """Gather key files for architectural analysis."""
    print("\n[PHASE 2] 🔍 Reading Key Files for Analysis...")
    
    context = {}
    
    # Server config
    if (PROJECT_PATH / "server" / "server.js").exists():
        context["server_main"] = read_file_safe(PROJECT_PATH / "server" / "server.js", 80)
    
    # Database config
    if (PROJECT_PATH / "server" / "config" / "db.js").exists():
        context["db_config"] = read_file_safe(PROJECT_PATH / "server" / "config" / "db.js", 60)
    
    # Package.json
    if (PROJECT_PATH / "package.json").exists():
        context["package_json"] = read_file_safe(PROJECT_PATH / "package.json", 150)
    
    # Requirements.txt
    if (PROJECT_PATH / "requirements.txt").exists():
        context["requirements_txt"] = read_file_safe(PROJECT_PATH / "requirements.txt", 100)
    
    # Pubspec.yaml
    if (PROJECT_PATH / "pubspec.yaml").exists():
        context["pubspec_yaml"] = read_file_safe(PROJECT_PATH / "pubspec.yaml", 100)
    
    # Firebase config
    if (PROJECT_PATH / "firebase.json").exists():
        context["firebase_json"] = read_file_safe(PROJECT_PATH / "firebase.json", 80)
    
    # Tailwind config
    if (PROJECT_PATH / "tailwind.config.js").exists():
        context["tailwind_config"] = read_file_safe(PROJECT_PATH / "tailwind.config.js", 60)
    
    # CI/CD workflows
    workflows_dir = PROJECT_PATH / ".github" / "workflows"
    if workflows_dir.exists():
        context["ci_workflows"] = ", ".join([f.name for f in workflows_dir.glob("*.yml")])
    
    print(f"  ✓ Context gathered: {len(context)} key files")
    return context

# ════════════════════════════════════════════════════════════════════════════
# PHASE 3-6: DEEP ARCHITECTURAL ANALYSIS
# ════════════════════════════════════════════════════════════════════════════

def run_deep_analysis(inventory: ProjectInventory, context: Dict[str, str]) -> str:
    """Run comprehensive deep analysis using LLM."""
    print("\n[PHASE 3-6] 🧠 Running Deep Architectural Analysis...")
    
    analysis_prompt = f"""
You are a Senior Principal Architect conducting a comprehensive deep analysis of the AirIsDrop repository.

PROJECT STRUCTURE:
- Server files ({len(inventory.server_files)}): {', '.join(inventory.server_files[:10])}...
- Public files ({len(inventory.public_files)}): Frontend/web assets
- Test files ({len(inventory.test_files)}): {', '.join(inventory.test_files[:5])}...
- CI/CD workflows ({len(inventory.infrastructure_files)}): {inventory.infrastructure_files}
- Backend Python ({len(inventory.backend_files)}): {', '.join(inventory.backend_files[:5])}...
- Mobile Dart ({len(inventory.mobile_files)}): {', '.join(inventory.mobile_files[:5])}...

KEY CONFIGURATION FILES:
{json.dumps(context, indent=2)[:3000]}...

ANALYSIS REQUIREMENTS:
1. **Architectural Audit**: Evaluate the multi-layer stack:
   - Node.js Express signaling server
   - Python FastAPI vision/spatial engine
   - MySQL Multi-AZ read/write splitting
   - Redis Sentinel for session management
   - Tailwind CSS + Stitch UI integration
   - Flutter mobile client
   - WebRTC P2P networking

2. **Dependency Check**: 
   - Identify outdated packages (compare versions against latest)
   - Flag vulnerable dependencies
   - Detect unused packages
   - Check peer dependency compatibility

3. **Feature & Security Gaps**:
   - Missing production features (monitoring, logging, alerting)
   - Anti-spoofing biometrics gaps
   - WebRTC fallback limitations
   - Rate limiting & auth gaps
   - Data encryption at rest/in-transit

4. **Bug & Performance Issues**:
   - Potential race conditions in P2P transfer
   - Memory leaks in vision/canvas streaming
   - Latency bottlenecks (signaling, WebRTC, database)
   - Connection pooling issues
   - Real-time data sync problems

5. **Enterprise Roadmap**:
   - Prioritized action plan (security → scaling → operations)
   - Specific tasks with effort estimates
   - Success metrics
   - Deployment strategy

Provide a structured, actionable analysis with specific file references and code examples where applicable.
"""

    try:
        response = llm.invoke([
            SystemMessage(content="You are an expert systems architect analyzing a production application."),
            HumanMessage(content=analysis_prompt)
        ])
        return response.content
    except Exception as e:
        return f"Analysis failed: {str(e)}"

# ════════════════════════════════════════════════════════════════════════════
# MAIN EXECUTION
# ════════════════════════════════════════════════════════════════════════════

def main():
    """Execute full analysis pipeline."""
    print("=" * 80)
    print("AirIsDrop Comprehensive Deep Analysis")
    print("=" * 80)
    
    # Phase 1: Inventory
    inventory = inventory_project()
    
    # Phase 2: Gather context
    context = gather_analysis_context()
    
    # Phase 3-6: Deep analysis
    analysis = run_deep_analysis(inventory, context)
    
    # Output results
    print("\n" + "=" * 80)
    print("ANALYSIS RESULTS")
    print("=" * 80)
    print(analysis)
    
    # Save to file
    output_file = PROJECT_PATH / "DEEP_ANALYSIS_REPORT.md"
    with open(output_file, 'w', encoding='utf-8') as f:
        f.write("# AirIsDrop Comprehensive Deep Analysis Report\n\n")
        f.write(f"Generated: {__import__('datetime').datetime.now().isoformat()}\n\n")
        f.write(analysis)
    
    print(f"\n✓ Report saved to: {output_file}")

if __name__ == "__main__":
    main()
