#pragma once
// v0.3.49 Piano: play pasted text as well as MIDI files. Platform-independent
// (tests/piano.cpp). Two formats; "Auto" picks one per text.
//
// Notes format (note names, one token per step):
//   tempo 120          set the tempo (beats per minute) from here on
//   len 1/2            default length of a step in beats (initially 1)
//   C4 D#4 Eb4         single notes (octave 4 contains middle C = MIDI 60)
//   C4:2  C4:1/2       a note with its own length in beats
//   [C4 E4 G4]  (C4 E4 G4):2   notes sounding together (chord)
//   R  R:2  .          rest
//   _  _:2             hold: the previous step sounds longer
//   |                  bar line, ignored
//   // comment         to the end of the line
//
// Virtual Piano format (letters as used by virtual-piano sheets):
//   1234567890qwertyuiopasdfghjklzxcvbnm  white keys C2..C7 (t = middle C)
//   !@$%^*(QWETYIOPSDGHJLZCVB            black keys C#2..A#6
//   tyu      letters written together: one step each (a quarter beat)
//   [tuo]    keys pressed together
//   space    a pause of one step; | or - a pause of two steps
//   newline  same as a space
// Rules for pauses differ between sheet sites; the ones above are the ones
// this parser uses. Other text formats are not recognised; such text is
// reported with the position and reason of the first unknown characters.
#include "piano-core.h"
#include <cctype>
#include <cmath>
#include <sstream>

namespace piano {
struct TextError { int line=0,column=0; std::string reason; };
struct TextResult {
 Song song; std::vector<TextError> errors;
 std::string format;    // "Notes" or "Virtual Piano"
 int steps=0;           // steps with at least one note
 double bpm=120;
 bool ok() const { return errors.empty()&&!song.notes.empty(); }
};

// "C4" -> 60, "C#4" 61, "Db4" 61, "B#3" 60, "Cb4" 59; -1 if not a note name.
inline int noteFromName(const std::string& s){
 if(s.size()<2)return -1;
 static const int base[7]={9,11,0,2,4,5,7};   // A B C D E F G
 const char L=(char)std::toupper((unsigned char)s[0]);if(L<'A'||L>'G')return -1;
 int n=base[L-'A'];size_t i=1;
 if(i<s.size()&&s[i]=='#'){++n;++i;}else if(i<s.size()&&s[i]=='b'&&i+1<s.size()&&(std::isdigit((unsigned char)s[i+1])||s[i+1]=='-')){--n;++i;}
 if(i>=s.size())return -1;
 bool neg=false;if(s[i]=='-'){neg=true;++i;}
 if(i>=s.size()||!std::isdigit((unsigned char)s[i]))return -1;
 int oct=0;for(;i<s.size();++i){if(!std::isdigit((unsigned char)s[i]))return -1;oct=oct*10+(s[i]-'0');if(oct>10)return -1;}
 if(neg)oct=-oct;
 const int midi=(oct+1)*12+n;
 return midi<0||midi>127?-1:midi;
}

// Virtual Piano key -> MIDI note (1 = C2 = 36, t = C4 = 60, m = C7 = 96).
inline int virtualPianoKey(char c){
 static const std::string whites="1234567890qwertyuiopasdfghjklzxcvbnm";
 static const std::string blacks="!@$%^*(QWETYIOPSDGHJLZCVB";
 static const int whiteStep[7]={0,2,4,5,7,9,11};
 auto w=whites.find(c);
 if(w!=std::string::npos){const int i=(int)w;return 36+(i/7)*12+whiteStep[i%7];}
 auto b=blacks.find(c);
 if(b!=std::string::npos){
  // black keys of each octave: C# D# F# G# A#
  static const int blackStep[5]={1,3,6,8,10};
  const int i=(int)b;return 36+(i/5)*12+blackStep[i%5];
 }
 return -1;
}

inline bool looksLikeNotesFormat(const std::string& src){
 // note-name tokens such as C4, F#3, Bb5, or a tempo/len directive
 int names=0,words=0;std::istringstream in(src);std::string w;
 while(in>>w){
  ++words;std::string t=w;
  while(!t.empty()&&(t.front()=='['||t.front()=='('))t.erase(0,1);
  while(!t.empty()&&(t.back()==']'||t.back()==')'))t.pop_back();
  auto colon=t.find(':');if(colon!=std::string::npos)t=t.substr(0,colon);
  if(noteFromName(t)>=0)++names;
  if(w=="tempo"||w=="len"||w.rfind("bpm=",0)==0)return true;
 }
 return words>0&&names*2>=words;
}

namespace detail {
struct Builder {
 TextResult r; double t=0;            // current time in ms
 std::vector<size_t> lastStep;        // note indices of the previous step (for "_")
 void step(const std::vector<int>& notes,double ms){
  lastStep.clear();
  for(int n:notes){lastStep.push_back(r.song.notes.size());r.song.notes.push_back({t,t+ms,n,0,96});}
  if(!notes.empty())++r.steps;
  t+=ms;
 }
 void rest(double ms){lastStep.clear();t+=ms;}
 void hold(double ms){for(auto i:lastStep)r.song.notes[i].end+=ms;t+=ms;}
 void error(int line,int col,const std::string& why){if(r.errors.size()<50)r.errors.push_back({line,col,why});}
 void finish(){
  auto& s=r.song;s.title="Text";s.tracks=1;
  for(auto& n:s.notes){s.events.push_back({n.start,0,0,n.note,n.velocity});s.events.push_back({n.end,1,0,n.note,0});}
  std::stable_sort(s.events.begin(),s.events.end(),[](const Event& x,const Event& y){if(x.ms!=y.ms)return x.ms<y.ms;return (x.kind==1?0:1)<(y.kind==1?0:1);});
  std::stable_sort(s.notes.begin(),s.notes.end(),[](const Note& x,const Note& y){return x.start<y.start;});
  for(auto& n:s.notes){s.maxNoteMs=std::max(s.maxNoteMs,n.end-n.start);s.lengthMs=std::max(s.lengthMs,n.end);}
  s.lengthMs=std::max(s.lengthMs,t);
 }
};
// "2", "0.5", "1/2", "3/4" -> beats; <0 when invalid.
inline double beats(const std::string& s){
 if(s.empty())return -1;
 auto slash=s.find('/');
 auto num=[](const std::string& x)->double{if(x.empty())return -1;bool dot=false;for(char c:x){if(c=='.'){if(dot)return -1;dot=true;}else if(!std::isdigit((unsigned char)c))return -1;}return std::atof(x.c_str());};
 if(slash==std::string::npos){double v=num(s);return v>0&&v<=64?v:-1;}
 double a=num(s.substr(0,slash)),b=num(s.substr(slash+1));
 if(a<=0||b<=0)return -1;const double v=a/b;return v<=64?v:-1;
}
} // namespace detail

inline TextResult parseNotesText(const std::string& src,double bpm){
 detail::Builder b;b.r.format="Notes";b.r.bpm=bpm;double len=1;
 std::istringstream lines(src);std::string line;int ln=0;
 while(std::getline(lines,line)){
  ++ln;if(!line.empty()&&line.back()=='\r')line.pop_back();
  auto cpos=line.find("//");if(cpos!=std::string::npos)line=line.substr(0,cpos);
  size_t i=0;
  auto skip=[&]{while(i<line.size()&&(std::isspace((unsigned char)line[i])||line[i]=='|'))++i;};
  auto word=[&]{size_t s=i;while(i<line.size()&&!std::isspace((unsigned char)line[i])&&line[i]!='|'&&line[i]!='['&&line[i]!=']'&&line[i]!='('&&line[i]!=')')++i;return line.substr(s,i-s);};
  auto splitDur=[&](std::string tok,int col,double& ms)->std::string{
   ms=len*60000.0/b.r.bpm;auto c=tok.find(':');
   if(c==std::string::npos)return tok;
   const double v=detail::beats(tok.substr(c+1));
   if(v<0)b.error(ln,col+(int)c+2,"length must be a number of beats such as 2, 0.5 or 1/2");else ms=v*60000.0/b.r.bpm;
   return tok.substr(0,c);
  };
  while(true){
   skip();if(i>=line.size())break;const int col=(int)i+1;
   if(line[i]=='['||line[i]=='('){
    const char close=line[i]=='['?']':')';++i;std::vector<int> chord;bool closed=false;
    while(i<line.size()){
     while(i<line.size()&&std::isspace((unsigned char)line[i]))++i;
     if(i<line.size()&&line[i]==close){++i;closed=true;break;}
     const int ncol=(int)i+1;auto w=word();
     if(w.empty()){b.error(ln,ncol,std::string("unexpected '")+line[i]+"' inside a chord");++i;continue;}
     const int n=noteFromName(w);if(n<0)b.error(ln,ncol,"'"+w+"' is not a note name (use C4, F#3, Bb5)");else chord.push_back(n);
    }
    if(!closed){b.error(ln,col,std::string("chord is not closed with '")+close+"'");break;}
    double ms=len*60000.0/b.r.bpm;
    if(i<line.size()&&line[i]==':'){const int at=(int)i;auto w=word();splitDur("x"+w,at-1,ms);}
    if(chord.empty())b.error(ln,col,"empty chord");else b.step(chord,ms);
    continue;
   }
   if(line[i]==']'||line[i]==')'){b.error(ln,col,std::string("'")+line[i]+"' without an opening bracket");++i;continue;}
   auto tok=word();
   if(tok=="tempo"||tok=="bpm"||tok.rfind("bpm=",0)==0||tok=="len"){
    std::string arg;
    if(tok.rfind("bpm=",0)==0)arg=tok.substr(4);else{skip();arg=word();}
    if(tok=="len"){const double v=detail::beats(arg);if(v<0)b.error(ln,col,"len needs a length in beats such as 1/2");else len=v;}
    else{const double v=std::atof(arg.c_str());if(v<20||v>400)b.error(ln,col,"tempo must be between 20 and 400 BPM");else b.r.bpm=v;}
    continue;
   }
   double ms=0;auto head=splitDur(tok,col-1,ms);
   if(head=="R"||head=="r"||head=="."){b.rest(ms);continue;}
   if(head=="_"){if(b.lastStep.empty())b.error(ln,col,"'_' (hold) needs a note before it");else b.hold(ms);continue;}
   const int n=noteFromName(head);
   if(n<0){b.error(ln,col,"'"+tok+"' is not a note, chord, rest (R) or hold (_)");continue;}
   b.step({n},ms);
  }
 }
 b.finish();return b.r;
}

inline TextResult parseVirtualPiano(const std::string& src,double bpm){
 detail::Builder b;b.r.format="Virtual Piano";b.r.bpm=bpm;
 const double unit=60000.0/bpm/4;   // one letter = a quarter beat
 std::istringstream lines(src);std::string line;int ln=0;
 while(std::getline(lines,line)){
  ++ln;if(!line.empty()&&line.back()=='\r')line.pop_back();
  for(size_t i=0;i<line.size();++i){
   const char c=line[i];const int col=(int)i+1;
   if(c==' '||c=='\t'){b.rest(unit);continue;}
   if(c=='|'||c=='-'){b.rest(unit*2);continue;}
   if(c=='['){
    std::vector<int> chord;size_t j=i+1;bool closed=false;
    for(;j<line.size();++j){if(line[j]==']'){closed=true;break;}if(line[j]==' ')continue;const int n=virtualPianoKey(line[j]);if(n<0){b.error(ln,(int)j+1,std::string("'")+line[j]+"' is not a Virtual Piano key");}else chord.push_back(n);}
    if(!closed){b.error(ln,col,"'[' is not closed with ']'");break;}
    if(chord.empty())b.error(ln,col,"empty chord");else b.step(chord,unit);
    i=j;continue;
   }
   if(c==']'){b.error(ln,col,"']' without '['");continue;}
   const int n=virtualPianoKey(c);
   if(n<0){b.error(ln,col,std::string("'")+c+"' is not a Virtual Piano key");continue;}
   b.step({n},unit);
  }
  b.rest(unit);   // end of line: same as a space
 }
 // Notes ring until the next key in the same voice is played: extend each
 // note over following pauses, up to four steps, so the trail is visible.
 auto& notes=b.r.song.notes;
 for(size_t i=0;i<notes.size();++i){
  double next=b.t;for(size_t j=i+1;j<notes.size();++j)if(notes[j].start>notes[i].start){next=notes[j].start;break;}
  notes[i].end=std::min(notes[i].start+unit*4,std::max(notes[i].end,next));
 }
 b.finish();return b.r;
}

// format: "Auto", "Notes" or "Virtual Piano"
inline TextResult parseText(const std::string& src,double bpm=120,const std::string& format="Auto"){
 if(bpm<20||bpm>400)bpm=120;
 const bool notes=format=="Notes"||(format=="Auto"&&looksLikeNotesFormat(src));
 auto r=notes?parseNotesText(src,bpm):parseVirtualPiano(src,bpm);
 if(r.errors.empty()&&r.song.notes.empty())r.errors.push_back({1,1,"no notes found"});
 return r;
}

inline std::string describe(const TextError& e,bool english){
 return english?"line "+std::to_string(e.line)+", column "+std::to_string(e.column)+": "+e.reason
              :std::to_string(e.line)+"行 "+std::to_string(e.column)+"文字目: "+e.reason;
}
} // namespace piano
