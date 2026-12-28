// How many people in the United States share a name, roughly. It answers one question for matching: is this name
// common enough that a city and an age could fit a stranger too?
//
// The figures are bands, not counts: each name sits in a band of "people per 100,000 residents", and the band's middle
// value stands for every name in it. Surnames follow the US Census Bureau's 2010 surname table; first names follow the
// Census Bureau's 1990 name files and the Social Security Administration's baby-name counts (all public domain).
//
// NOT YET CHECKED AGAINST THE SOURCE FILES: the lists were written by hand from those rankings as remembered, and
// cover only the most frequent names. A name may sit one band too high or too low, or be missing. A missing name is
// therefore "unknown", never "uncommon": matching asks for as much proof as for a common name, until the lists are
// regenerated from the Census and SSA files.

const band = (perHundredThousand: number, names: string): [number, string[]] => [perHundredThousand, names.split(/\s+/).filter(Boolean)]

const SURNAME_BANDS = [
  band(450, 'smith johnson williams brown jones garcia miller davis rodriguez martinez hernandez'),
  band(
    200,
    `lopez gonzalez wilson anderson thomas taylor moore jackson martin lee perez thompson white harris sanchez clark ramirez lewis robinson walker
     young allen king wright scott torres nguyen hill flores green`,
  ),
  band(
    100,
    `adams nelson baker hall rivera campbell mitchell carter roberts gomez phillips evans turner diaz parker cruz edwards collins reyes stewart
     morris morales murphy cook rogers gutierrez ortiz morgan cooper peterson bailey reed kelly howard ramos kim cox ward richardson watson brooks
     chavez wood james bennett gray mendoza ruiz hughes price alvarez castillo sanders patel myers long ross foster`,
  ),
  band(
    55,
    `jimenez powell jenkins perry russell sullivan bell coleman butler henderson barnes gonzales fisher vasquez simmons romero jordan patterson
     alexander hamilton graham reynolds griffin wallace moreno west cole hayes bryant herrera gibson ellis tran medina aguilar stevens murray ford
     castro marshall owens harrison fernandez mcdonald woods washington kennedy wells vargas henry chen freeman webb tucker guzman burns crawford
     olson simpson porter hunter gordon mendez silva shaw snyder mason dixon munoz hunt hicks holmes palmer wagner black robertson boyd rose stone
     salazar fox warren mills meyer rice schmidt garza daniels ferguson nichols stephens soto weaver ryan gardner payne grant dunn kelley spencer
     hawkins arnold pierce vazquez hansen peters santos hart bradley knight elliott cunningham duncan armstrong hudson carroll lane riley andrews
     alvarado ray delgado berry perkins hoffman johnston matthews pena richards contreras willis carpenter lawrence sandoval guerrero george
     chapman rios estrada ortega watkins greene nunez wheeler valdez harper burke larson santiago maldonado morrison franklin carlson austin
     dominguez carr lawson jacobs obrien lynch singh vega bishop montgomery oliver jensen harvey williamson gilbert dean sims espinoza howell li
     wong reid hanson le mccoy garrett burton fuller wang weber welch rojas lucas marquez fields park yang little banks padilla day walsh bowman
     schultz luna fowler mejia`,
  ),
  band(
    20,
    `barrett bates beck becker benson bush byrd caldwell cannon carson casey chambers chan chandler christensen clarke cohen colon conner craig
     cross curry curtis davidson dawson douglas doyle erickson fitzgerald fleming fletcher frazier french gibbs goodman goodwin gregory gross
     hale hammond hardy harmon harrington haynes higgins hodges holland holt hopkins horton hubbard ingram jennings joseph keller klein lambert
     leonard lindsey logan love lowe lyons mack mann manning maxwell may mcbride mccarthy mccormick mcdaniel mcgee mckinney mclaughlin miles
     moody moran moss mullins neal newman newton norman norris osborne page parks parsons paul pearson phelps potter powers quinn ramsey reese
     reeves rhodes robbins rodgers rowe sharp shelton sherman simon steele stevenson strickland swanson tate terry thornton todd townsend tyler
     vaughn walters walton warner waters watts wilkins wise wolfe yates zimmerman acosta avila ayala cabrera calderon camacho campos cardenas
     cervantes cortez deleon duran figueroa fuentes gallegos juarez leon lozano macias miranda molina montoya navarro ochoa pacheco robles
     rosales salinas serrano solis suarez trevino trujillo velasquez villarreal zamora lin liu zhang wu huang chang cho choi pham vu vo ho lam
     khan ali shah ahmed hoang huynh phan truong dang bui do ngo duong yu xu zhao sun ma hu zhou lu kumar sharma gupta desai mehta reddy rao
     friedman goldberg katz levy schwartz shapiro weiss kaufman rosenberg mueller schneider schroeder bauer koch wolf lang krueger hoffmann olsen
     nielsen petersen andersen johansen larsen sorensen gallagher doherty donovan flynn brennan byrne kane malone mcguire mahoney maloney nolan
     oconnor odonnell oneill reilly sweeney bradford briggs brock bryan buchanan burgess burnett cain callahan carey cobb cochran collier combs
     conley cummings daniel dalton dennis dillon drake eaton english estes farmer floyd francis garner gates gill glover greer guerra hampton
     hancock hensley hines hobbs hodge hogan hoover house houston huff humphrey jefferson kirby kirk lamb lancaster landry lara livingston lloyd
     marsh mathis mccall mcclain mcintosh mckenzie mclean melton mercer merritt middleton monroe morse morton nash noble norton owen patton
     pittman poole pratt preston pruitt randall randolph rich richmond roach roth rush savage shepherd short singleton skinner sparks stafford
     stanley stokes summers sutton underwood vance wade wall ware wilcox wilkerson wilkinson winters woodard york`,
  ),
] as const

const FIRST_NAME_BANDS = [
  band(1400, 'james john robert michael william david mary'),
  band(650, 'richard charles joseph thomas christopher daniel paul mark donald george patricia linda barbara elizabeth jennifer maria'),
  band(
    300,
    `kenneth steven edward brian ronald anthony kevin jason matthew gary timothy jose larry jeffrey frank scott eric stephen andrew raymond gregory
     joshua jerry dennis walter patrick peter susan margaret dorothy lisa nancy karen betty helen sandra donna carol ruth sharon michelle laura sarah
     kimberly deborah jessica shirley cynthia angela melissa`,
  ),
  band(
    120,
    `harold douglas henry carl arthur ryan roger joe juan jack albert jonathan justin terry gerald keith samuel willie ralph lawrence nicholas roy
     benjamin bruce brandon adam harry fred wayne billy steve louis jeremy aaron randy howard eugene carlos russell bobby victor martin ernest
     phillip todd jesse craig alan shawn clarence sean philip chris johnny earl jimmy antonio danny bryan tony luis mike stanley leonard nathan dale
     manuel rodney curtis norman allen marvin vincent glenn travis jeff chad jacob lee melvin alfred kyle francis bradley jesus herbert frederick
     ray joel edwin don eddie ricky troy randall barry alexander bernard mario leroy francisco marcus theodore clifford miguel oscar jay jim tom
     calvin alex jon ronnie bill lloyd tommy leon derek warren darrell jerome floyd leo alvin tim wesley gordon dean greg jorge dustin pedro
     derrick dan zachary corey maurice vernon roberto hector shane ricardo sam rick brent ramon charlie tyler gilbert gene marc reginald ruben
     brett angel nathaniel rafael edgar raul ben gabriel adrian christian javier fernando cody austin dylan cameron hunter connor caleb isaiah
     jordan evan luke ethan mason logan lucas jackson aiden elijah jayden liam noah ian trevor
     amy anna rebecca virginia kathleen pamela martha debra amanda stephanie carolyn christine marie janet catherine frances ann joyce diane alice
     julie heather teresa doris gloria evelyn jean cheryl mildred katherine joan ashley judith rose janice kelly nicole judy christina kathy
     theresa beverly denise tammy irene jane lori rachel marilyn andrea kathryn louise sara anne jacqueline wanda bonnie julia ruby lois tina
     phyllis norma paula diana annie lillian emily robin peggy crystal gladys rita dawn connie florence tracy edna tiffany carmen rosa cindy grace
     wendy victoria edith kim sherry sylvia josephine thelma shannon sheila ethel ellen elaine marjorie carrie charlotte monica esther pauline
     emma juanita anita rhonda hazel amber eva debbie april leslie clara lucille jamie joanne eleanor valerie danielle megan alicia suzanne
     michele gail bertha darlene veronica jill erin geraldine lauren cathy joann lorraine lynn sally regina erica beatrice dolores bernice audrey
     yvonne annette june samantha marion dana stacy ana renee ida vivian roberta holly brittany melanie loretta yolanda jeanette laurie katie
     kristen vanessa alma sue elsie beth jeanne olivia sophia isabella ava mia madison chloe abigail hannah alexis taylor kayla jasmine morgan
     brianna`,
  ),
] as const

const index = (bands: readonly (readonly [number, string[]])[]) => {
  const map = new Map<string, number>()
  for (const [rate, names] of bands) for (const n of names) if (!map.has(n)) map.set(n, rate)
  return map
}
const SURNAMES = index(SURNAME_BANDS)
const FIRST_NAMES = index(FIRST_NAME_BANDS)

/** Per 100,000, for a name that is not listed: outside the most frequent few hundred. */
const UNLISTED_SURNAME = 3
const UNLISTED_FIRST_NAME = 20
const US_RESIDENTS = 330_000_000

const surnameRate = (parts: readonly string[]): number => {
  const rates = parts.map((p) => SURNAMES.get(p) ?? UNLISTED_SURNAME)
  if (rates.length < 2) return rates[0] ?? UNLISTED_SURNAME
  // A double surname is far rarer than either half: roughly the product of the two shares, doubled for the families
  // that always carry two surnames.
  return (2 * rates[0]! * rates[1]!) / 100_000
}

/** A frequent surname that is not also a frequent first name ("garcia"; not "thomas"). Lower-case, no punctuation. */
export const mostlySurname = (word: string): boolean => SURNAMES.has(word) && !FIRST_NAMES.has(word)

/** A frequent first name. Lower-case. Many are ordinary words too ("will", "mark"). */
export const commonFirstName = (word: string): boolean => FIRST_NAMES.has(word)

/**
 * About how many US residents have this first and last name (lower-case, no punctuation; a hyphenated or double
 * surname comes as its parts). An order of magnitude, not a count.
 */
export function estimatedNamesakes(first: string, lastParts: readonly string[]): number {
  const firstRate = FIRST_NAMES.get(first) ?? UNLISTED_FIRST_NAME
  return Math.round((firstRate / 100_000) * (surnameRate(lastParts) / 100_000) * US_RESIDENTS)
}

/**
 * From this many namesakes on, a city and an age are not proof. In a metropolitan area of a million people, a name
 * shared by 300 residents nationwide has about a 1 in 30 chance of a second holder within a year of the same age
 * (300 x 1M/330M x 3/80), which is too often to remove someone's listing without asking.
 */
export const COMMON_NAME_AT = 300

export type NameFrequency = 'common' | 'uncommon' | 'unknown'

/**
 * Common, uncommon, or not known. Uncommon needs every part in the lists: a name that is missing may be rare, or may be
 * one the lists forgot, and nothing here tells the two apart.
 */
export function nameFrequency(first: string, lastParts: readonly string[]): NameFrequency {
  if (estimatedNamesakes(first, lastParts) >= COMMON_NAME_AT) return 'common'
  return lastParts.length > 0 && FIRST_NAMES.has(first) && lastParts.every((p) => SURNAMES.has(p)) ? 'uncommon' : 'unknown'
}
